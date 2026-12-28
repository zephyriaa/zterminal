//! Verified immutable `SegmentStore` market-bar archive for local Bar Replay & caching.

use crate::{err, hash, now_ms, ChartBar, Result, Store};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use zt_core::{
    encode_local_bar_segment, prepare_local_chart_scene, LocalChartScene, LocalSceneRequest,
    MAXIMUM_LOCAL_SCENE_CANDLES,
};
use zt_protocol::{Bar, DataStatus};
use zt_storage::{SegmentKey, SegmentStore};

const MAX_ARCHIVE_BARS: usize = 50_000;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveBarPoint {
    pub t: u64,
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
    pub v: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveBarsInput {
    pub provider: String,
    pub symbol: String,
    pub timeframe: String,
    pub interval_ms: u64,
    #[serde(default)]
    pub tick_size: Option<f64>,
    #[serde(default)]
    pub quantity_step: Option<f64>,
    pub bars: Vec<ArchiveBarPoint>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedDatasetSummary {
    pub id: String,
    pub provider: String,
    pub symbol: String,
    pub timeframe: String,
    pub interval_ms: u64,
    pub tick_size: f64,
    pub quantity_step: f64,
    pub from_ms: u64,
    pub to_ms: u64,
    pub bar_count: usize,
    pub segment_sha256: String,
    pub updated_at_ms: u64,
}

fn validate_part(raw: &str, label: &str) -> Result<String> {
    let clean = raw.trim();
    if clean.is_empty()
        || clean.len() > 64
        || !clean
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.')
    {
        return Err(format!("Invalid archive {label}"));
    }
    Ok(clean.to_string())
}

fn dataset_id(provider: &str, symbol: &str, timeframe: &str) -> String {
    format!(
        "{}:{}:{}",
        provider.to_ascii_lowercase(),
        symbol.to_ascii_uppercase(),
        timeframe
    )
}

fn safe_scale(explicit: Option<f64>, fallback: f64) -> f64 {
    match explicit {
        Some(v) if v.is_finite() && v > 0.0 => v,
        _ => fallback,
    }
}

fn quantize_i64(value: f64, step: f64) -> Result<i64> {
    let q = (value / step).round();
    if !q.is_finite() || q < 0.0 || q > 9_007_199_254_740_991.0 {
        return Err("Archived bar value exceeds exact integer representation".into());
    }
    Ok(q as i64)
}

impl Store {
    pub fn archive_market_bars(&mut self, input: ArchiveBarsInput) -> Result<ArchivedDatasetSummary> {
        let provider = validate_part(&input.provider, "provider")?.to_ascii_lowercase();
        let symbol = validate_part(&input.symbol, "symbol")?.to_ascii_uppercase();
        let timeframe = validate_part(&input.timeframe, "timeframe")?;
        if input.interval_ms == 0 || input.bars.is_empty() {
            return Err("Archive requires a positive interval and at least one bar".into());
        }
        let id = dataset_id(&provider, &symbol, &timeframe);

        let mut merged: BTreeMap<u64, ArchiveBarPoint> = BTreeMap::new();
        // Merge with existing archived bars for the same (provider, symbol, timeframe) if readable.
        if let Ok(existing) = self.read_archived_market_bars(&provider, &symbol, &timeframe, None, None) {
            for bar in existing {
                merged.insert(
                    bar.t,
                    ArchiveBarPoint {
                        t: bar.t,
                        o: bar.o,
                        h: bar.h,
                        l: bar.l,
                        c: bar.c,
                        v: bar.v,
                    },
                );
            }
        }
        for bar in input.bars {
            if ![bar.o, bar.h, bar.l, bar.c, bar.v].iter().all(|v| v.is_finite())
                || bar.o <= 0.0
                || bar.h <= 0.0
                || bar.l <= 0.0
                || bar.c <= 0.0
                || bar.v < 0.0
            {
                continue;
            }
            merged.insert(bar.t, bar);
        }
        if merged.is_empty() {
            return Err("No valid finite bars supplied for archiving".into());
        }
        // Keep the most recent MAX_ARCHIVE_BARS bars if over budget.
        let ordered: Vec<ArchiveBarPoint> = {
            let values: Vec<ArchiveBarPoint> = merged.into_values().collect();
            if values.len() > MAX_ARCHIVE_BARS {
                values[values.len() - MAX_ARCHIVE_BARS..].to_vec()
            } else {
                values
            }
        };

        let min_price = ordered
            .iter()
            .map(|b| b.l)
            .fold(f64::INFINITY, f64::min);
        let default_tick = if min_price >= 1_000.0 {
            0.01
        } else if min_price >= 1.0 {
            0.0001
        } else {
            0.000001
        };
        let tick_size = safe_scale(input.tick_size, default_tick);
        let quantity_step = safe_scale(input.quantity_step, 0.0001);

        let interval_ns = input
            .interval_ms
            .checked_mul(1_000_000)
            .ok_or("Archive interval overflow")?;
        let from_ms = ordered[0].t;
        let to_ms = ordered[ordered.len() - 1].t;
        let start_ns = from_ms
            .checked_mul(1_000_000)
            .ok_or("Archive timestamp overflow")?;

        let proto_bars: Vec<Bar> = ordered
            .iter()
            .enumerate()
            .map(|(idx, b)| {
                let open_ticks = quantize_i64(b.o, tick_size)?;
                let close_ticks = quantize_i64(b.c, tick_size)?;
                let high_ticks = quantize_i64(b.h, tick_size)?.max(open_ticks).max(close_ticks);
                let low_ticks = quantize_i64(b.l, tick_size)?.min(open_ticks).min(close_ticks);
                let volume = quantize_i64(b.v, quantity_step)?.max(0);
                let open_time_ns = b
                    .t
                    .checked_mul(1_000_000)
                    .ok_or("Bar timestamp overflow")?;
                Ok(Bar {
                    symbol_id: 1,
                    open_time_ns,
                    interval_ns,
                    open_ticks,
                    high_ticks,
                    low_ticks,
                    close_ticks,
                    volume,
                    last_sequence: (idx + 1) as u64,
                    data_status: DataStatus::Live,
                })
            })
            .collect::<Result<Vec<_>>>()?;

        let updated_at_ms = now_ms();
        let key = SegmentKey {
            symbol_id: 1,
            interval_ns,
            start_ns,
        };
        let bytes = encode_local_bar_segment(key, updated_at_ms * 1_000_000, &proto_bars).map_err(err)?;
        let sha256 = hash(&bytes);

        let segment_dir = self.root.join("bar_segments").join(&sha256);
        let segment_store = SegmentStore::open(&segment_dir).map_err(err)?;
        match segment_store.read(key) {
            Ok((_, existing)) if existing == bytes => (),
            Ok(_) => return Err("Existing bar archive segment differs".into()),
            Err(zt_storage::StorageError::SegmentMissing(_)) => {
                segment_store
                    .write(key, &bytes, updated_at_ms * 1_000_000, DataStatus::Live)
                    .map_err(err)?;
            }
            Err(e) => return Err(err(e)),
        }

        let bar_count = proto_bars.len();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        tx.execute(
            "INSERT INTO bar_archive_segments(
                id, provider, symbol, timeframe, interval_ms, tick_size, quantity_step,
                from_ms, to_ms, bar_count, segment_sha256, segment_key_start_ns, updated_at_ms
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
               interval_ms=excluded.interval_ms,
               tick_size=excluded.tick_size,
               quantity_step=excluded.quantity_step,
               from_ms=excluded.from_ms,
               to_ms=excluded.to_ms,
               bar_count=excluded.bar_count,
               segment_sha256=excluded.segment_sha256,
               segment_key_start_ns=excluded.segment_key_start_ns,
               updated_at_ms=excluded.updated_at_ms",
            params![
                id,
                provider,
                symbol,
                timeframe,
                input.interval_ms as i64,
                tick_size,
                quantity_step,
                from_ms as i64,
                to_ms as i64,
                bar_count as i64,
                sha256,
                start_ns as i64,
                updated_at_ms as i64
            ],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;

        Ok(ArchivedDatasetSummary {
            id,
            provider,
            symbol,
            timeframe,
            interval_ms: input.interval_ms,
            tick_size,
            quantity_step,
            from_ms,
            to_ms,
            bar_count,
            segment_sha256: sha256,
            updated_at_ms,
        })
    }

    pub fn read_archived_market_bars(
        &self,
        provider: &str,
        symbol: &str,
        timeframe: &str,
        from_ms: Option<u64>,
        to_ms: Option<u64>,
    ) -> Result<Vec<ChartBar>> {
        let provider = validate_part(provider, "provider")?.to_ascii_lowercase();
        let symbol = validate_part(symbol, "symbol")?.to_ascii_uppercase();
        let timeframe = validate_part(timeframe, "timeframe")?;
        let id = dataset_id(&provider, &symbol, &timeframe);

        let row: Option<(i64, f64, f64, i64, String, i64, i64)> = self
            .conn
            .query_row(
                "SELECT interval_ms, tick_size, quantity_step, bar_count, segment_sha256, segment_key_start_ns, updated_at_ms
                 FROM bar_archive_segments WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .optional()
            .map_err(err)?;
        let Some((interval_ms_i, tick_size, quantity_step, bar_count_i, sha256, start_ns_i, updated_at_ms_i)) = row else {
            return Ok(Vec::new());
        };

        let key = SegmentKey {
            symbol_id: 1,
            interval_ns: (interval_ms_i.max(1) as u64) * 1_000_000,
            start_ns: start_ns_i.max(0) as u64,
        };
        let segment_store = SegmentStore::open(self.root.join("bar_segments").join(&sha256)).map_err(err)?;
        let (_, bytes) = segment_store.read(key).map_err(err)?;
        if hash(&bytes) != sha256 {
            return Err("Archived bar segment SHA-256 integrity failed; data withheld".into());
        }

        let total = bar_count_i.max(0) as usize;
        let mut out = Vec::with_capacity(total);
        let mut first = 0usize;
        while first < total {
            let chunk = (total - first).min(MAXIMUM_LOCAL_SCENE_CANDLES);
            match prepare_local_chart_scene(
                &segment_store,
                key,
                LocalSceneRequest::new(first, chunk).map_err(err)?,
                (updated_at_ms_i.max(0) as u64) * 1_000_000 + 1,
                u64::MAX,
            )
            .map_err(err)?
            {
                LocalChartScene::Renderable(scene) => {
                    for b in &scene.candles {
                        let t = b.open_time_ns / 1_000_000;
                        if from_ms.is_some_and(|f| t < f) || to_ms.is_some_and(|to| t > to) {
                            continue;
                        }
                        out.push(ChartBar {
                            t,
                            o: b.open_ticks as f64 * tick_size,
                            h: b.high_ticks as f64 * tick_size,
                            l: b.low_ticks as f64 * tick_size,
                            c: b.close_ticks as f64 * tick_size,
                            v: b.volume as f64 * quantity_step,
                        });
                    }
                }
                LocalChartScene::Withheld { .. } => {
                    return Err("Archived bar scene unavailable; data withheld".into());
                }
            }
            first += chunk;
        }
        Ok(out)
    }

    pub fn list_archived_market_datasets(&self) -> Result<Vec<ArchivedDatasetSummary>> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, provider, symbol, timeframe, interval_ms, tick_size, quantity_step,
                        from_ms, to_ms, bar_count, segment_sha256, updated_at_ms
                 FROM bar_archive_segments ORDER BY updated_at_ms DESC, id ASC",
            )
            .map_err(err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ArchivedDatasetSummary {
                    id: r.get(0)?,
                    provider: r.get(1)?,
                    symbol: r.get(2)?,
                    timeframe: r.get(3)?,
                    interval_ms: r.get::<_, i64>(4)?.max(0) as u64,
                    tick_size: r.get(5)?,
                    quantity_step: r.get(6)?,
                    from_ms: r.get::<_, i64>(7)?.max(0) as u64,
                    to_ms: r.get::<_, i64>(8)?.max(0) as u64,
                    bar_count: r.get::<_, i64>(9)?.max(0) as usize,
                    segment_sha256: r.get(10)?,
                    updated_at_ms: r.get::<_, i64>(11)?.max(0) as u64,
                })
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        Ok(rows)
    }

    pub fn delete_archived_market_dataset(&mut self, id: &str) -> Result<bool> {
        let sha: Option<String> = self
            .conn
            .query_row(
                "SELECT segment_sha256 FROM bar_archive_segments WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let removed = self
            .conn
            .execute("DELETE FROM bar_archive_segments WHERE id=?1", [id])
            .map_err(err)?;
        if let Some(segment_sha) = sha {
            let shared: i64 = self
                .conn
                .query_row(
                    "SELECT count(*) FROM bar_archive_segments WHERE segment_sha256=?1",
                    [&segment_sha],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if shared == 0 {
                let _ = std::fs::remove_dir_all(self.root.join("bar_segments").join(segment_sha));
            }
        }
        Ok(removed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_bars(start_ms: u64, count: usize) -> Vec<ArchiveBarPoint> {
        (0..count)
            .map(|i| {
                let t = start_ms + (i as u64) * 60_000;
                let base = 50_000.0 + (i as f64) * 10.0;
                ArchiveBarPoint {
                    t,
                    o: base,
                    h: base + 15.0,
                    l: base - 5.0,
                    c: base + 8.0,
                    v: 12.5,
                }
            })
            .collect()
    }

    #[test]
    fn archives_merges_reads_and_deletes_verified_segments() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path()).unwrap();

        let s1 = store
            .archive_market_bars(ArchiveBarsInput {
                provider: "binance".into(),
                symbol: "BTCUSDT".into(),
                timeframe: "1m".into(),
                interval_ms: 60_000,
                tick_size: Some(0.01),
                quantity_step: Some(0.01),
                bars: sample_bars(1_700_000_000_000, 10),
            })
            .unwrap();
        assert_eq!(s1.bar_count, 10);

        // Merge overlapping range.
        let s2 = store
            .archive_market_bars(ArchiveBarsInput {
                provider: "binance".into(),
                symbol: "BTCUSDT".into(),
                timeframe: "1m".into(),
                interval_ms: 60_000,
                tick_size: Some(0.01),
                quantity_step: Some(0.01),
                bars: sample_bars(1_700_000_000_000 + 5 * 60_000, 10),
            })
            .unwrap();
        assert_eq!(s2.bar_count, 15);

        let subset = store
            .read_archived_market_bars(
                "binance",
                "BTCUSDT",
                "1m",
                Some(1_700_000_000_000 + 2 * 60_000),
                Some(1_700_000_000_000 + 6 * 60_000),
            )
            .unwrap();
        assert_eq!(subset.len(), 5);
        assert!((subset[0].o - 50_020.0).abs() < 0.02);

        let list = store.list_archived_market_datasets().unwrap();
        assert_eq!(list.len(), 1);
        assert!(store.delete_archived_market_dataset(&s2.id).unwrap());
        assert!(store.list_archived_market_datasets().unwrap().is_empty());
    }

    #[test]
    fn detects_corrupt_segment_bytes_on_read() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path()).unwrap();
        let bars: Vec<ArchiveBarPoint> = (0..5)
            .map(|i| {
                let t = 1_700_000_100_000 + (i as u64) * 300_000;
                let base = 50_000.0 + (i as f64) * 10.0;
                ArchiveBarPoint { t, o: base, h: base + 15.0, l: base - 5.0, c: base + 8.0, v: 12.5 }
            })
            .collect();
        let summary = store
            .archive_market_bars(ArchiveBarsInput {
                provider: "bybit".into(),
                symbol: "ETHUSDT".into(),
                timeframe: "5m".into(),
                interval_ms: 300_000,
                tick_size: Some(0.01),
                quantity_step: Some(0.01),
                bars,
            })
            .unwrap();

        let seg_dir = dir.path().join("bar_segments").join(&summary.segment_sha256).join("segments");
        for entry in std::fs::read_dir(seg_dir).unwrap() {
            let path = entry.unwrap().path();
            std::fs::write(&path, b"corrupted").unwrap();
        }
        assert!(store.read_archived_market_bars("bybit", "ETHUSDT", "5m", None, None).is_err());
    }
}

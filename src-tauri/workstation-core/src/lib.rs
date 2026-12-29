//! Device-owned workstation persistence. No network, execution or worker access.
use rusqlite::{params, Connection, OptionalExtension};
use rust_decimal::{prelude::ToPrimitive, Decimal};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zt_core::{
    encode_local_bar_segment, prepare_local_chart_scene, LocalChartScene, LocalSceneRequest,
};
use zt_domain::{
    ArtifactReference, ChartDocumentV3, DocumentReference, ValidatedDocument, WorkspaceDocumentV2,
};
use zt_protocol::{Bar, DataStatus};
use zt_storage::{SegmentKey, SegmentStore};

pub type Result<T> = std::result::Result<T, String>;
pub const MAX_IMPORT_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_MIRRORED_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024 + 512 * 1024;
pub const MAX_CALENDAR_CACHE_BYTES: usize = 4 * 1024 * 1024;
pub mod alerts_store;
pub mod bar_archive;
pub mod catalog;
pub mod paper;
pub mod presentation;
pub mod native;
pub mod startup;
pub mod strategy;
const MAX_BARS: usize = 100_000;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Dataset {
    pub version: u16,
    pub symbol: String,
    pub source_name: String,
    pub source: ArtifactReference,
    pub segment: ArtifactReference,
    pub tick_size: f64,
    pub quantity_step: f64,
    pub interval_ms: u64,
    pub from_ms: u64,
    pub count: usize,
    pub imported_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact_units: Option<native::ExactUnits>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub document: WorkspaceDocumentV2,
    pub chart: ChartDocumentV3,
    pub dataset: Option<Dataset>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strategy: Option<strategy::LocalStrategy>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub updated_at_ms: Option<u64>,
}

/// This command accepts contents, never a path supplied by the webview.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Import {
    pub csv: String,
    pub source_name: String,
    pub symbol: String,
    pub interval_ms: u64,
    pub tick_size: f64,
    pub quantity_step: f64,
}

#[derive(Serialize)]
pub struct ChartBar {
    pub t: u64,
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
    pub v: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirroredWorkspaceInput {
    pub id: String,
    pub owner_id: Option<String>,
    pub updated_at_ms: i64,
    pub last_opened_at_ms: i64,
    pub dirty: bool,
    pub cloud_revision: Option<i64>,
    pub payload: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirroredWorkspaceRow {
    pub id: String,
    pub owner_id: Option<String>,
    pub updated_at_ms: i64,
    pub last_opened_at_ms: i64,
    pub dirty: bool,
    pub cloud_revision: Option<i64>,
    pub payload: String,
    pub hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarCacheEntry {
    pub provider_id: String,
    pub fetched_at_ms: i64,
    pub payload: String,
}

fn validate_mirrored_id(id: &str) -> Result<()> {
    if id.trim().is_empty()
        || id.len() > 128
        || id.chars().any(|ch| ch.is_control() || matches!(ch, '/' | '\\'))
    {
        return Err("Invalid mirrored workspace identifier".into());
    }
    Ok(())
}

fn validate_calendar_provider_id(provider_id: &str) -> Result<()> {
    if provider_id.is_empty()
        || provider_id.len() > 32
        || !provider_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err("Invalid calendar cache provider identifier".into());
    }
    Ok(())
}

pub struct Store {
    conn: Connection,
    root: PathBuf,
}
impl Store {
    pub fn open(root: impl AsRef<Path>) -> Result<Self> {
        let root = root.as_ref().to_path_buf();
        std::fs::create_dir_all(&root).map_err(err)?;
        let mut conn = Connection::open(root.join("workstation.sqlite3")).map_err(err)?;
        conn.busy_timeout(std::time::Duration::from_secs(3))
            .map_err(err)?;
        conn.create_scalar_function("zt_lower",1,rusqlite::functions::FunctionFlags::SQLITE_UTF8 | rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,|ctx|Ok(ctx.get::<String>(0)?.to_lowercase())).map_err(err)?;
        conn.create_collation("zt_name",|a,b|a.to_lowercase().cmp(&b.to_lowercase())).map_err(err)?;
        let version: u32 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(err)?;
        if version > 5 {
            return Err("Unsupported newer workstation database; no downgrade performed".into());
        }
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")
            .map_err(err)?;
        if version == 0 {
            let tx = conn.transaction().map_err(err)?;
            tx.execute_batch("CREATE TABLE artifacts(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
                CREATE TABLE workspaces(id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, payload BLOB NOT NULL, hash TEXT NOT NULL);
                CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                PRAGMA user_version=1;").map_err(err)?;
            tx.commit().map_err(err)?;
        }
        if version < 2 {
            let tx = conn.transaction().map_err(err)?;
            tx.execute_batch("CREATE TABLE workspace_metadata(id TEXT PRIMARY KEY, updated_at_ms INTEGER NOT NULL);
                CREATE TABLE studies(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL, source_hash TEXT NOT NULL, source_bytes INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
                CREATE TABLE catalog_trash(id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload BLOB NOT NULL, deleted_at_ms INTEGER NOT NULL);
                PRAGMA user_version=2;").map_err(err)?;
            tx.commit().map_err(err)?;
        }
        if version < 3 {
            let tx = conn.transaction().map_err(err)?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS workspace_snapshots_v3(
                    id TEXT PRIMARY KEY,
                    owner_id TEXT,
                    updated_at_ms INTEGER NOT NULL,
                    last_opened_at_ms INTEGER NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0,
                    cloud_revision INTEGER,
                    payload BLOB NOT NULL,
                    hash TEXT NOT NULL
                );
                PRAGMA user_version=3;",
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
        }
        if version < 4 {
            let tx = conn.transaction().map_err(err)?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS calendar_cache(
                    provider_id TEXT PRIMARY KEY,
                    fetched_at_ms INTEGER NOT NULL,
                    payload BLOB NOT NULL,
                    hash TEXT NOT NULL
                );
                PRAGMA user_version=4;",
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
        }
        if version < 5 {
            let tx = conn.transaction().map_err(err)?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS bar_archive_segments(
                    id TEXT PRIMARY KEY,
                    provider TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    timeframe TEXT NOT NULL,
                    interval_ms INTEGER NOT NULL,
                    tick_size REAL NOT NULL,
                    quantity_step REAL NOT NULL,
                    from_ms INTEGER NOT NULL,
                    to_ms INTEGER NOT NULL,
                    bar_count INTEGER NOT NULL,
                    segment_sha256 TEXT NOT NULL,
                    segment_key_start_ns INTEGER NOT NULL,
                    updated_at_ms INTEGER NOT NULL
                );
                PRAGMA user_version=5;",
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
        }
        Ok(Self { conn, root })
    }

    pub fn list(&self) -> Result<Vec<Summary>> {
        self.conn
            .prepare("SELECT w.id,w.name,w.revision,m.updated_at_ms FROM workspaces w LEFT JOIN workspace_metadata m ON m.id=w.id ORDER BY w.name,w.id")
            .map_err(err)?
            .query_map([], |r| {
                Ok(Summary {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    revision: r.get(2)?,
                    updated_at_ms: r.get(3)?,
                })
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)
    }

    pub fn restore(&self) -> Result<Option<Workspace>> {
        let id: Option<String> = self
            .conn
            .query_row("SELECT value FROM state WHERE key='last'", [], |r| r.get(0))
            .optional()
            .map_err(err)?;
        id.map(|id| self.load(&id)).transpose()
    }

    pub fn select(&self, id: &str) -> Result<Workspace> {
        let workspace = self.load(id)?;
        let tx=self.conn.unchecked_transaction().map_err(err)?;
        self.conn.execute("INSERT INTO state VALUES('last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [id]).map_err(err)?;
        self.conn.execute("INSERT INTO state VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![format!("opened:{id}"),now_ms().to_string()]).map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(workspace)
    }

    fn artifact(&self, reference: &ArtifactReference) -> Result<Vec<u8>> {
        reference.validate()?;
        let bytes: Vec<u8> = self
            .conn
            .query_row(
                "SELECT bytes FROM artifacts WHERE hash=?",
                [&reference.sha256],
                |r| r.get(0),
            )
            .map_err(err)?;
        if bytes.len() as u64 != reference.bytes || hash(&bytes) != reference.sha256 {
            return Err("Local artifact integrity check failed; data withheld".into());
        }
        Ok(bytes)
    }

    fn put_artifact(&self, bytes: &[u8]) -> Result<ArtifactReference> {
        let reference = ArtifactReference {
            sha256: hash(bytes),
            bytes: bytes.len() as u64,
        };
        self.conn
            .execute(
                "INSERT OR IGNORE INTO artifacts VALUES (?,?)",
                params![reference.sha256, bytes],
            )
            .map_err(err)?;
        // A pre-existing corrupted blob must not be silently accepted.
        self.artifact(&reference)?;
        Ok(reference)
    }

    pub fn create(&mut self, id: String, name: String) -> Result<Workspace> {
        zt_domain::validate_id(&id)?;
        if self.list()?.iter().any(|w| w.id == id) {
            return Err("Workspace already exists".into());
        }
        let workspace = Workspace {
            document: WorkspaceDocumentV2 {
                version: 2,
                id,
                revision: 1,
                name,
                documents: vec![],
                active_document: None,
                presentation: None,
            },
            chart: ChartDocumentV3 {
                version: 3,
                id: "primary-chart".into(),
                revision: 1,
                dataset: None,
                interval_ms: 60_000,
                visible_from_ms: None,
                visible_to_ms: None,
                indicators: vec![],
                drawings: None,
                replay: None,
            },
            dataset: None,
            strategy: None,
        };
        self.commit(workspace, 0)
    }

    fn validate(&self, w: &Workspace) -> Result<()> {
        w.document.validate()?;
        w.chart.validate()?;
        if w.chart.id != "primary-chart" {
            return Err("Unsupported chart identity".into());
        }
        self.presentation_for(w)?;
        self.drawings_for(w)?;
        if let Some(replay) = &w.chart.replay {
            let Some(dataset_ref) = &w.chart.dataset else {
                return Err("Replay requires an imported dataset".into());
            };
            if &replay.dataset != dataset_ref {
                return Err("Replay dataset reference mismatch".into());
            }
            if let Some(d) = &w.dataset {
                let end = d
                    .interval_ms
                    .checked_mul(d.count as u64)
                    .and_then(|span| d.from_ms.checked_add(span))
                    .ok_or("Dataset coverage overflow")?;
                if replay.from_ms < d.from_ms as i64 || replay.to_ms > end as i64 {
                    return Err("Replay bounds exceed retained dataset history".into());
                }
            }
        }
        let chart = w
            .document
            .documents
            .first()
            .ok_or("Chart reference missing")?;
        if w.document.documents.len() != 1 + usize::from(w.strategy.is_some())
            || w.document.active_document.as_deref() != Some(w.chart.id.as_str())
            || chart.id != w.chart.id
            || chart.revision != w.chart.revision
            || self.artifact(&chart.artifact)? != serde_json::to_vec(&w.chart).map_err(err)?
        {
            return Err("Workspace/chart reference mismatch".into());
        }
        if let Some(strategy) = &w.strategy {
            self.validate_strategy(strategy)?;
            let reference = &w.document.documents[1];
            if reference.id != strategy.document.id
                || reference.revision != strategy.document.revision
                || self.artifact(&reference.artifact)?
                    != serde_json::to_vec(&strategy.document).map_err(err)?
            {
                return Err("Workspace/strategy reference mismatch".into());
            }
        }
        match (&w.dataset, &w.chart.dataset) {
            (None, None) => (),
            (Some(d), Some(reference)) => {
                if ![1, 2].contains(&d.version)
                    || (d.version == 2 && d.exact_units.is_none())
                    || reference.id != "imported-history"
                    || reference.revision != 1
                    || self.artifact(&reference.artifact)? != serde_json::to_vec(d).map_err(err)?
                {
                    return Err("Dataset reference mismatch".into());
                }
                self.artifact(&d.source)?;
                self.artifact(&d.segment)?;
                if w.chart.interval_ms != d.interval_ms {
                    return Err("Chart interval differs from dataset".into());
                }
            }
            _ => return Err("Dataset/chart ownership mismatch".into()),
        }
        Ok(())
    }

    pub fn load(&self, id: &str) -> Result<Workspace> {
        zt_domain::validate_id(id)?;
        let (bytes, digest): (Vec<u8>, String) = self
            .conn
            .query_row(
                "SELECT payload,hash FROM workspaces WHERE id=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(err)?;
        if hash(&bytes) != digest {
            return Err("Workspace integrity failed".into());
        }
        let workspace: Workspace = serde_json::from_slice(&bytes).map_err(err)?;
        self.validate(&workspace)?;
        Ok(workspace)
    }

    pub fn save(
        &mut self,
        id: &str,
        revision: u64,
        name: String,
        from: Option<i64>,
        to: Option<i64>,
    ) -> Result<Workspace> {
        let mut w = self.load(id)?;
        if w.document.revision != revision {
            return Err("Workspace changed; reopen before saving".into());
        }
        if name.trim().is_empty() || name.len() > 256 {
            return Err("Invalid workspace name".into());
        }
        if let (Some(from), Some(to), Some(dataset)) = (from, to, &w.dataset) {
            let end = dataset
                .interval_ms
                .checked_mul(dataset.count as u64)
                .and_then(|span| dataset.from_ms.checked_add(span))
                .ok_or("Dataset coverage overflow")?;
            if from < 0
                || to <= from
                || (from as u64) < dataset.from_ms
                || (to as u64) > end
                || ((to - from) as u64) < dataset.interval_ms
            {
                return Err("Viewport is outside retained history or narrower than one bar".into());
            }
        }
        w.document.name = name.trim().into();
        w.document.revision += 1;
        w.chart.revision += 1;
        w.chart.visible_from_ms = from;
        w.chart.visible_to_ms = to;
        self.commit(w, revision)
    }

    fn commit(&mut self, mut w: Workspace, expected: u64) -> Result<Workspace> {
        w.chart.validate()?;
        let reference = self.put_artifact(&serde_json::to_vec(&w.chart).map_err(err)?)?;
        w.document.documents = vec![DocumentReference {
            id: w.chart.id.clone(),
            revision: w.chart.revision,
            artifact: reference,
        }];
        if let Some(strategy) = &w.strategy {
            w.document.documents.push(DocumentReference {
                id: strategy.document.id.clone(),
                revision: strategy.document.revision,
                artifact: self
                    .put_artifact(&serde_json::to_vec(&strategy.document).map_err(err)?)?,
            });
        }
        w.document.active_document = Some(w.chart.id.clone());
        self.validate(&w)?;
        let bytes = serde_json::to_vec(&w).map_err(err)?;
        let tx = self
            .conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(err)?;
        let actual: Option<u64> = tx
            .query_row(
                "SELECT revision FROM workspaces WHERE id=?",
                [&w.document.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if actual.unwrap_or(0) != expected {
            return Err("Workspace changed; reopen before saving".into());
        }
        tx.execute("INSERT INTO workspaces VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,revision=excluded.revision,payload=excluded.payload,hash=excluded.hash",
            params![w.document.id,w.document.name,w.document.revision,bytes,hash(&bytes)]).map_err(err)?;
        tx.execute("INSERT INTO state VALUES('last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [&w.document.id]).map_err(err)?;
        tx.execute("INSERT INTO workspace_metadata VALUES(?,?) ON CONFLICT(id) DO UPDATE SET updated_at_ms=excluded.updated_at_ms", params![w.document.id,now_ms()]).map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(w)
    }

    pub fn import(&mut self, id: &str, revision: u64, input: Import) -> Result<Workspace> {
        self.import_with_units(id, revision, input, None)
    }

    pub(crate) fn import_with_units(
        &mut self,
        id: &str,
        revision: u64,
        input: Import,
        exact: Option<native::ExactUnits>,
    ) -> Result<Workspace> {
        let mut w = self.load(id)?;
        if w.document.revision != revision {
            return Err("Workspace changed; reopen before importing".into());
        }
        let bars = match &exact {
            Some(units) => parse_csv_with_units(
                &input,
                now_ms(),
                &units.price_step,
                &units.quantity_step,
                true,
            )?,
            None => parse_csv(&input, now_ms())?,
        };
        let key = SegmentKey {
            symbol_id: 1,
            interval_ns: input.interval_ms * 1_000_000,
            start_ns: bars[0].open_time_ns,
        };
        let imported_at = now_ms();
        let bytes = encode_local_bar_segment(key, imported_at * 1_000_000, &bars).map_err(err)?;
        let segment = self.put_artifact(&bytes)?;
        let store = SegmentStore::open(self.root.join(&segment.sha256)).map_err(err)?;
        match store.read(key) {
            Ok((_, existing)) if existing == bytes => (),
            Ok(_) => return Err("Existing local segment differs".into()),
            Err(zt_storage::StorageError::SegmentMissing(_)) => {
                store
                    .write(key, &bytes, imported_at * 1_000_000, DataStatus::Live)
                    .map_err(err)?;
            }
            Err(e) => return Err(err(e)),
        }
        let dataset = Dataset {
            version: if exact.is_some() { 2 } else { 1 },
            symbol: input.symbol.trim().into(),
            source_name: input.source_name,
            source: self.put_artifact(input.csv.as_bytes())?,
            segment,
            tick_size: input.tick_size,
            quantity_step: input.quantity_step,
            interval_ms: input.interval_ms,
            from_ms: bars[0].open_time_ns / 1_000_000,
            count: bars.len(),
            imported_at_ms: imported_at,
            exact_units: exact,
        };
        w.chart.dataset = Some(DocumentReference {
            id: "imported-history".into(),
            revision: 1,
            artifact: self.put_artifact(&serde_json::to_vec(&dataset).map_err(err)?)?,
        });
        w.chart.interval_ms = dataset.interval_ms;
        w.chart.visible_from_ms = None;
        w.chart.visible_to_ms = None;
        w.chart.revision += 1;
        w.document.revision += 1;
        w.dataset = Some(dataset);
        self.commit(w, revision)
    }

    pub fn scene(&self, id: &str, first: usize, count: usize) -> Result<Vec<ChartBar>> {
        let w = self.load(id)?;
        let d = w.dataset.ok_or("No imported historical data available")?;
        let store = SegmentStore::open(self.root.join(&d.segment.sha256)).map_err(err)?;
        let key = SegmentKey {
            symbol_id: 1,
            interval_ns: d.interval_ms * 1_000_000,
            start_ns: d.from_ms * 1_000_000,
        };
        let (_, bytes) = store.read(key).map_err(err)?;
        if hash(&bytes) != d.segment.sha256 {
            return Err("Segment SHA-256 integrity failed; data withheld".into());
        }
        // Historical inspection is intentionally independent of live freshness.
        // Legacy engine `Live` encodes structural validity; the UI always says imported history.
        match prepare_local_chart_scene(
            &store,
            key,
            LocalSceneRequest::new(first, count).map_err(err)?,
            d.imported_at_ms * 1_000_000 + 1,
            u64::MAX,
        )
        .map_err(err)?
        {
            LocalChartScene::Renderable(scene) => Ok(scene
                .candles
                .iter()
                .map(|b| ChartBar {
                    t: b.open_time_ns / 1_000_000,
                    o: b.open_ticks as f64 * d.tick_size,
                    h: b.high_ticks as f64 * d.tick_size,
                    l: b.low_ticks as f64 * d.tick_size,
                    c: b.close_ticks as f64 * d.tick_size,
                    v: b.volume as f64 * d.quantity_step,
                })
                .collect()),
            LocalChartScene::Withheld { .. } => {
                Err("Historical scene unavailable; data withheld".into())
            }
        }
    }

    pub fn mirror_workspace_snapshot(&mut self, input: MirroredWorkspaceInput) -> Result<String> {
        validate_mirrored_id(&input.id)?;
        if input.payload.is_empty() || input.payload.len() > MAX_MIRRORED_SNAPSHOT_BYTES {
            return Err("Mirrored workspace snapshot exceeds size bounds".into());
        }
        serde_json::from_str::<serde_json::Value>(&input.payload)
            .map_err(|_| "Mirrored workspace snapshot must be valid JSON".to_string())?;
        let payload_bytes = input.payload.as_bytes();
        let digest = hash(payload_bytes);
        let tx = self
            .conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(err)?;
        tx.execute(
            "INSERT INTO workspace_snapshots_v3(id, owner_id, updated_at_ms, last_opened_at_ms, dirty, cloud_revision, payload, hash)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               owner_id=excluded.owner_id,
               updated_at_ms=excluded.updated_at_ms,
               last_opened_at_ms=excluded.last_opened_at_ms,
               dirty=excluded.dirty,
               cloud_revision=excluded.cloud_revision,
               payload=excluded.payload,
               hash=excluded.hash",
            params![
                input.id,
                input.owner_id,
                input.updated_at_ms,
                input.last_opened_at_ms,
                i64::from(input.dirty),
                input.cloud_revision,
                payload_bytes,
                digest
            ],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(digest)
    }

    pub fn list_mirrored_workspaces(&self) -> Result<Vec<MirroredWorkspaceRow>> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, owner_id, updated_at_ms, last_opened_at_ms, dirty, cloud_revision, payload, hash
                 FROM workspace_snapshots_v3
                 ORDER BY MAX(last_opened_at_ms, updated_at_ms) DESC, id ASC",
            )
            .map_err(err)?;
        let raw_rows = stmt
            .query_map([], |r| {
                let dirty_int: i64 = r.get(4)?;
                let payload: Vec<u8> = r.get(6)?;
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    dirty_int != 0,
                    r.get::<_, Option<i64>>(5)?,
                    payload,
                    r.get::<_, String>(7)?,
                ))
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;

        let mut rows = Vec::with_capacity(raw_rows.len());
        for (id, owner_id, updated_at_ms, last_opened_at_ms, dirty, cloud_revision, bytes, row_hash) in raw_rows {
            if hash(&bytes) != row_hash {
                return Err("Mirrored workspace integrity failed".into());
            }
            let payload = String::from_utf8(bytes).map_err(err)?;
            rows.push(MirroredWorkspaceRow {
                id,
                owner_id,
                updated_at_ms,
                last_opened_at_ms,
                dirty,
                cloud_revision,
                payload,
                hash: row_hash,
            });
        }
        Ok(rows)
    }

    pub fn delete_mirrored_workspace(&mut self, id: &str) -> Result<bool> {
        validate_mirrored_id(id)?;
        let removed = self
            .conn
            .execute("DELETE FROM workspace_snapshots_v3 WHERE id=?", [id])
            .map_err(err)?;
        Ok(removed > 0)
    }

    pub fn get_calendar_cache(&self, provider_id: &str) -> Result<Option<CalendarCacheEntry>> {
        validate_calendar_provider_id(provider_id)?;
        let row: Option<(i64, Vec<u8>, String)> = self
            .conn
            .query_row(
                "SELECT fetched_at_ms, payload, hash FROM calendar_cache WHERE provider_id=?",
                [provider_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(err)?;
        let Some((fetched_at_ms, bytes, row_hash)) = row else {
            return Ok(None);
        };
        if hash(&bytes) != row_hash {
            return Err("Local calendar cache integrity check failed".into());
        }
        let payload = String::from_utf8(bytes).map_err(err)?;
        Ok(Some(CalendarCacheEntry {
            provider_id: provider_id.to_string(),
            fetched_at_ms,
            payload,
        }))
    }

    pub fn put_calendar_cache(
        &mut self,
        provider_id: &str,
        fetched_at_ms: i64,
        payload: &str,
    ) -> Result<()> {
        validate_calendar_provider_id(provider_id)?;
        if payload.is_empty() || payload.len() > MAX_CALENDAR_CACHE_BYTES {
            return Err("Calendar cache payload exceeds size bounds".into());
        }
        let payload_bytes = payload.as_bytes();
        let digest = hash(payload_bytes);
        let tx = self
            .conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(err)?;
        tx.execute(
            "INSERT INTO calendar_cache(provider_id, fetched_at_ms, payload, hash)
             VALUES(?, ?, ?, ?)
             ON CONFLICT(provider_id) DO UPDATE SET
               fetched_at_ms=excluded.fetched_at_ms,
               payload=excluded.payload,
               hash=excluded.hash",
            params![provider_id, fetched_at_ms, payload_bytes, digest],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(())
    }
}

fn units(value: &str, step: f64) -> Result<i64> {
    let value = Decimal::from_str_exact(value).map_err(err)?;
    let step = Decimal::from_str_exact(&step.to_string()).map_err(err)?;
    if value <= Decimal::ZERO
        || step <= Decimal::ZERO
        || value.checked_rem(step) != Some(Decimal::ZERO)
    {
        return Err(
            "OHLCV must be positive and exactly representable in the declared increments".into(),
        );
    }
    value
        .checked_div(step)
        .and_then(|n| n.to_i64())
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or_else(|| "OHLCV integer units exceed the supported exact bound".into())
}

fn parse_csv(input: &Import, now: u64) -> Result<Vec<Bar>> {
    parse_csv_with_units(
        input,
        now,
        &input.tick_size.to_string(),
        &input.quantity_step.to_string(),
        false,
    )
}

fn parse_csv_with_units(
    input: &Import,
    now: u64,
    price_step: &str,
    quantity_step: &str,
    native: bool,
) -> Result<Vec<Bar>> {
    if input.csv.len() > MAX_IMPORT_BYTES
        || input.symbol.trim().is_empty()
        || input.symbol.len() > 80
        || input.source_name.is_empty()
        || input.source_name.len() > 256
        || ![input.tick_size, input.quantity_step]
            .iter()
            .all(|x| x.is_finite() && *x > 0.0)
        || ![
            60_000, 300_000, 900_000, 1_800_000, 3_600_000, 14_400_000, 86_400_000,
        ]
        .contains(&input.interval_ms)
    {
        return Err("Invalid import size, identity, units or timeframe".into());
    }
    let mut lines = input.csv.trim().lines();
    if lines.next().map(str::trim) != Some("t,o,h,l,c,v") {
        return Err("CSV header must be t,o,h,l,c,v (UTC epoch milliseconds; prices/volume in declared units)".into());
    }
    let mut bars: Vec<Bar> = vec![];
    for (index, line) in lines.enumerate() {
        if index >= MAX_BARS {
            return Err("Import exceeds 100,000 bars".into());
        }
        let values: Vec<_> = line.split(',').map(str::trim).collect();
        if values.len() != 6 || values.iter().any(|s| s.is_empty()) {
            return Err(format!("Invalid CSV row {}", index + 2));
        }
        let t: u64 = values[0].parse().map_err(err)?;
        if !t.is_multiple_of(input.interval_ms)
            || t.checked_add(input.interval_ms).is_none_or(|end| end > now)
            || t > u64::MAX / 1_000_000
            || bars
                .last()
                .is_some_and(|b| b.open_time_ns / 1_000_000 + input.interval_ms != t)
        {
            return Err(
                "History contains unordered, duplicate, gap, future or unaligned timestamps".into(),
            );
        }
        bars.push(Bar {
            symbol_id: 1,
            open_time_ns: t * 1_000_000,
            interval_ns: input.interval_ms * 1_000_000,
            open_ticks: if native {
                native::units(values[1], price_step, false)?
            } else {
                units(values[1], input.tick_size)?
            },
            high_ticks: if native {
                native::units(values[2], price_step, false)?
            } else {
                units(values[2], input.tick_size)?
            },
            low_ticks: if native {
                native::units(values[3], price_step, false)?
            } else {
                units(values[3], input.tick_size)?
            },
            close_ticks: if native {
                native::units(values[4], price_step, false)?
            } else {
                units(values[4], input.tick_size)?
            },
            volume: if native {
                native::units(values[5], quantity_step, true)?
            } else {
                units(values[5], input.quantity_step)?
            },
            last_sequence: index as u64 + 1,
            data_status: DataStatus::Live,
        });
    }
    if bars.is_empty() {
        return Err("CSV contains no history".into());
    }
    // Existing engine codec enforces OHLC and continuity; no repair or deduplication.
    encode_local_bar_segment(
        SegmentKey {
            symbol_id: 1,
            interval_ns: input.interval_ms * 1_000_000,
            start_ns: bars[0].open_time_ns,
        },
        now * 1_000_000,
        &bars,
    )
    .map_err(err)?;
    Ok(bars)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn import(csv: &str) -> Import {
        Import {
            csv: csv.into(),
            source_name: "test fixture.csv".into(),
            symbol: "TEST".into(),
            interval_ms: 60_000,
            tick_size: 0.5,
            quantity_step: 1.0,
        }
    }
    const CSV: &str = "t,o,h,l,c,v\n60000,10,12,9,11,2\n120000,11,13,10,12,3\n180000,12,14,11,13,4";
    #[test]
    fn vertical_slice_restarts_without_original_file_and_conflicts_preserve_commit() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        assert!(store.restore().unwrap().is_none());
        let w = store.create("one".into(), "Local chart".into()).unwrap();
        let w = store.import(&w.document.id, 1, import(CSV)).unwrap();
        assert_eq!(store.scene("one", 0, 3).unwrap()[2].c, 13.0);
        store
            .save(
                "one",
                w.document.revision,
                "Saved chart".into(),
                Some(60000),
                Some(180000),
            )
            .unwrap();
        assert!(store
            .save("one", w.document.revision, "Stale".into(), None, None)
            .is_err());
        drop(store);
        let store = Store::open(root.path()).unwrap();
        let restored = store.restore().unwrap().unwrap();
        assert_eq!(restored.document.name, "Saved chart");
        assert_eq!(restored.chart.visible_from_ms, Some(60000));
        assert_eq!(store.scene("one", 0, 3).unwrap().len(), 3);
        assert_eq!(store.list().unwrap().len(), 1);
    }
    #[test]
    fn invalid_imports_are_rejected_without_mutating_workspace() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        store.create("one".into(), "Chart".into()).unwrap();
        for csv in [
            CSV.replace("120000", "60000"),
            CSV.replace("120000", "240000"),
            CSV.replace("12,9", "8,9"),
            CSV.replace("10,12", "10.1,12"),
            CSV.replace(",2\n", ",0\n"),
            "t,o,h,l,c,v\n".into(),
        ] {
            assert!(store.import("one", 1, import(&csv)).is_err(), "{csv}");
            assert_eq!(store.load("one").unwrap().document.revision, 1);
        }
        assert!(parse_csv(&import(CSV), 100000).is_err());
        assert!(store.scene("one", 0, 3).is_err());
    }
    #[test]
    fn corrupt_artifacts_and_newer_schema_fail_closed() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        store.create("one".into(), "Chart".into()).unwrap();
        store.import("one", 1, import(CSV)).unwrap();
        store
            .conn
            .execute("UPDATE artifacts SET bytes=X'00'", [])
            .unwrap();
        assert!(store.restore().is_err());
        assert!(store.scene("one", 0, 3).is_err());
        store.conn.execute_batch("PRAGMA user_version=99;").unwrap();
        drop(store);
        assert!(Store::open(root.path()).is_err());
    }

    #[test]
    fn selection_is_durable_and_bounded_scenes_withhold_modified_segments() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        store.create("one".into(), "One".into()).unwrap();
        let w = store.import("one", 1, import(CSV)).unwrap();
        store.create("two".into(), "Two".into()).unwrap();
        assert_eq!(store.restore().unwrap().unwrap().document.id, "two");
        store.select("one").unwrap();
        assert_eq!(store.restore().unwrap().unwrap().document.id, "one");
        assert!(store.scene("one", 0, 2001).is_err());
        assert!(store.scene("one", 2, 2).is_err());
        let segment = root
            .path()
            .join(w.dataset.unwrap().segment.sha256)
            .join("segments");
        let path = std::fs::read_dir(segment)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        std::fs::write(path, b"corrupt test segment").unwrap();
        assert!(store.scene("one", 0, 3).is_err());
        // Corrupt scene is withheld while the workspace's editable intent remains readable.
        assert_eq!(store.load("one").unwrap().document.name, "One");
    }

    #[test]
    fn input_resource_bounds_are_enforced() {
        assert!(units("10.0000000001", 0.5).is_err());
        assert_eq!(units("0.3", 0.1).unwrap(), 3);
        assert!(units("NaN", 0.1).is_err());
        let mut oversized = import(CSV);
        oversized.csv = "x".repeat(MAX_IMPORT_BYTES + 1);
        assert!(parse_csv(&oversized, u64::MAX / 1_000_000).is_err());
        let mut too_many = String::from("t,o,h,l,c,v\n");
        for i in 1..=100_001 {
            too_many.push_str(&format!("{},10,12,9,11,2\n", i * 60_000u64));
        }
        assert!(parse_csv(&import(&too_many), u64::MAX / 1_000_000).is_err());
    }

    #[test]
    fn mirrored_v3_snapshots_upgrade_from_v2_and_fail_closed_on_tampering() {
        let root = tempfile::tempdir().unwrap();
        let db_path = root.path().join("workstation.sqlite3");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE artifacts(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
                 CREATE TABLE workspaces(id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, payload BLOB NOT NULL, hash TEXT NOT NULL);
                 CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE workspace_metadata(id TEXT PRIMARY KEY, updated_at_ms INTEGER NOT NULL);
                 CREATE TABLE studies(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL, source_hash TEXT NOT NULL, source_bytes INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
                 CREATE TABLE catalog_trash(id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload BLOB NOT NULL, deleted_at_ms INTEGER NOT NULL);
                 PRAGMA user_version=2;",
            )
            .unwrap();
        }

        let mut store = Store::open(root.path()).unwrap();
        let version: u32 = store
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 5);

        // Existing v2 workspaces remain functional after v3 migration.
        store.create("legacy-one".into(), "Legacy".into()).unwrap();
        assert_eq!(store.list().unwrap().len(), 1);

        let digest = store
            .mirror_workspace_snapshot(MirroredWorkspaceInput {
                id: "123e4567-e89b-12d3-a456-426614174000".into(),
                owner_id: None,
                updated_at_ms: 1_700_000_000_000,
                last_opened_at_ms: 1_700_000_000_500,
                dirty: false,
                cloud_revision: None,
                payload: r#"{"snapshot":{"id":"123e4567-e89b-12d3-a456-426614174000"}}"#.into(),
            })
            .unwrap();
        assert_eq!(digest.len(), 64);

        drop(store);
        let mut reopened = Store::open(root.path()).unwrap();
        let rows = reopened.list_mirrored_workspaces().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "123e4567-e89b-12d3-a456-426614174000");

        // Oversized payload is rejected.
        assert!(reopened
            .mirror_workspace_snapshot(MirroredWorkspaceInput {
                id: "oversized".into(),
                owner_id: None,
                updated_at_ms: 1,
                last_opened_at_ms: 1,
                dirty: false,
                cloud_revision: None,
                payload: "x".repeat(MAX_MIRRORED_SNAPSHOT_BYTES + 1),
            })
            .is_err());

        // Tampered payload fails integrity check on read.
        reopened
            .conn
            .execute("UPDATE workspace_snapshots_v3 SET payload=X'7B7D'", [])
            .unwrap();
        assert!(reopened.list_mirrored_workspaces().is_err());

        assert!(reopened
            .delete_mirrored_workspace("123e4567-e89b-12d3-a456-426614174000")
            .unwrap());
        assert!(reopened.list_mirrored_workspaces().unwrap().is_empty());
    }

    #[test]
    fn calendar_cache_persists_and_fails_closed_on_tampering() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        assert!(store.get_calendar_cache("bls").unwrap().is_none());

        store
            .put_calendar_cache("bls", 1_700_000_000_000, "BEGIN:VCALENDAR\nEND:VCALENDAR")
            .unwrap();
        let entry = store.get_calendar_cache("bls").unwrap().unwrap();
        assert_eq!(entry.provider_id, "bls");
        assert_eq!(entry.fetched_at_ms, 1_700_000_000_000);
        assert!(entry.payload.contains("VCALENDAR"));

        assert!(store
            .put_calendar_cache("bls", 1_700_000_000_000, &"x".repeat(MAX_CALENDAR_CACHE_BYTES + 1))
            .is_err());

        store
            .conn
            .execute("UPDATE calendar_cache SET payload=X'7B7D' WHERE provider_id='bls'", [])
            .unwrap();
        assert!(store.get_calendar_cache("bls").is_err());
    }
}

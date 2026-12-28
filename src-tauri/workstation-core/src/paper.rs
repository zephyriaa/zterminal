//! Local paper execution engine using SQLite WAL (`rusqlite 0.31`) and exact `Decimal` math.
//!
//! Strictly paper-only: no network transport, no credentials, no real order routing.

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use rust_decimal::{prelude::FromPrimitive, prelude::ToPrimitive, Decimal};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::str::FromStr;
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_INITIAL_CASH: &str = "100000.00";
const DEFAULT_FEE_BPS: &str = "4";
const DEFAULT_SLIPPAGE_BPS: &str = "1";
const MAX_ORDER_NOTIONAL: &str = "500000";
const MAX_FILL_HISTORY: i64 = 100;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn dec_from_str(value: &str) -> Result<Decimal, String> {
    Decimal::from_str(value).map_err(|_| format!("Invalid stored decimal value '{value}'"))
}

fn dec_from_f64(value: f64, label: &str) -> Result<Decimal, String> {
    if !value.is_finite() || value <= 0.0 {
        return Err(format!("{label} must be a finite positive number"));
    }
    Decimal::from_f64(value)
        .map(|d| d.round_dp(8).normalize())
        .filter(|d| *d > Decimal::ZERO)
        .ok_or_else(|| format!("{label} could not be represented as an exact decimal"))
}

fn normalize_symbol(symbol: &str) -> Result<String, String> {
    let upper = symbol.trim().to_ascii_uppercase();
    let stripped = upper
        .strip_suffix("-SWAP")
        .or_else(|| upper.strip_suffix("_SWAP"))
        .unwrap_or(&upper);
    let cleaned: String = stripped
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect();
    if cleaned.is_empty() || cleaned.len() > 32 {
        return Err("Paper order symbol must be 1-32 alphanumeric characters".into());
    }
    Ok(cleaned)
}

fn dec_to_f64(value: Decimal) -> f64 {
    value.to_f64().unwrap_or(0.0)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperPosition {
    pub symbol: String,
    pub qty: f64,
    pub avg_entry_price: f64,
    pub last_mark_price: f64,
    pub unrealized_pnl: f64,
    pub notional_usd: f64,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperOrder {
    pub id: String,
    pub symbol: String,
    pub side: String,
    pub order_type: String,
    pub qty: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit_price: Option<f64>,
    pub status: String,
    pub filled_qty: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avg_fill_price: Option<f64>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperFill {
    pub id: String,
    pub order_id: String,
    pub symbol: String,
    pub side: String,
    pub qty: f64,
    pub price: f64,
    pub fee: f64,
    pub realized_pnl: f64,
    pub filled_at_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperAccountState {
    pub mode: String,
    pub cash: f64,
    pub equity: f64,
    pub unrealized_pnl: f64,
    pub realized_pnl: f64,
    pub total_fees: f64,
    pub kill_switch: bool,
    pub fee_bps: f64,
    pub slippage_bps: f64,
    pub positions: Vec<PaperPosition>,
    pub open_orders: Vec<PaperOrder>,
    pub fills: Vec<PaperFill>,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacePaperOrderRequest {
    pub symbol: String,
    pub side: String,
    pub order_type: String,
    pub qty: f64,
    #[serde(default)]
    pub limit_price: Option<f64>,
    pub current_price: f64,
    #[serde(default)]
    pub ts_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperOrderOutcome {
    pub order: PaperOrder,
    pub fills: Vec<PaperFill>,
    pub state: PaperAccountState,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperTickOutcome {
    pub filled_count: usize,
    pub fills: Vec<PaperFill>,
    pub state: PaperAccountState,
}

pub struct PaperStore {
    conn: Connection,
}

impl PaperStore {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, String> {
        let root = root.as_ref();
        std::fs::create_dir_all(root).map_err(err)?;
        let conn = Connection::open(root.join("paper_execution.sqlite3")).map_err(err)?;
        conn.busy_timeout(std::time::Duration::from_secs(3))
            .map_err(err)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=FULL;
             PRAGMA foreign_keys=ON;
             CREATE TABLE IF NOT EXISTS paper_account (
                 id INTEGER PRIMARY KEY CHECK(id=1),
                 cash TEXT NOT NULL,
                 realized_pnl TEXT NOT NULL,
                 total_fees TEXT NOT NULL,
                 kill_switch INTEGER NOT NULL DEFAULT 0,
                 fee_bps TEXT NOT NULL,
                 slippage_bps TEXT NOT NULL,
                 updated_at_ms INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS paper_positions (
                 symbol TEXT PRIMARY KEY,
                 qty TEXT NOT NULL,
                 avg_entry_price TEXT NOT NULL,
                 last_mark_price TEXT NOT NULL,
                 updated_at_ms INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS paper_orders (
                 id TEXT PRIMARY KEY,
                 symbol TEXT NOT NULL,
                 side TEXT NOT NULL,
                 order_type TEXT NOT NULL,
                 qty TEXT NOT NULL,
                 limit_price TEXT,
                 status TEXT NOT NULL,
                 filled_qty TEXT NOT NULL,
                 avg_fill_price TEXT,
                 created_at_ms INTEGER NOT NULL,
                 updated_at_ms INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS paper_fills (
                 id TEXT PRIMARY KEY,
                 order_id TEXT NOT NULL REFERENCES paper_orders(id),
                 symbol TEXT NOT NULL,
                 side TEXT NOT NULL,
                 qty TEXT NOT NULL,
                 price TEXT NOT NULL,
                 fee TEXT NOT NULL,
                 realized_pnl TEXT NOT NULL,
                 filled_at_ms INTEGER NOT NULL
             );",
        )
        .map_err(err)?;

        let existing: Option<i64> = conn
            .query_row("SELECT id FROM paper_account WHERE id=1", [], |r| r.get(0))
            .optional()
            .map_err(err)?;
        if existing.is_none() {
            conn.execute(
                "INSERT INTO paper_account(id, cash, realized_pnl, total_fees, kill_switch, fee_bps, slippage_bps, updated_at_ms)
                 VALUES(1, ?1, '0', '0', 0, ?2, ?3, ?4)",
                params![DEFAULT_INITIAL_CASH, DEFAULT_FEE_BPS, DEFAULT_SLIPPAGE_BPS, now_ms() as i64],
            )
            .map_err(err)?;
        }
        Ok(Self { conn })
    }

    pub fn snapshot(&self) -> Result<PaperAccountState, String> {
        let (cash_s, realized_s, fees_s, kill_int, fee_bps_s, slip_bps_s, updated_ms): (
            String,
            String,
            String,
            i64,
            String,
            String,
            i64,
        ) = self
            .conn
            .query_row(
                "SELECT cash, realized_pnl, total_fees, kill_switch, fee_bps, slippage_bps, updated_at_ms
                 FROM paper_account WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .map_err(err)?;

        let cash = dec_from_str(&cash_s)?;
        let realized_pnl = dec_from_str(&realized_s)?;
        let total_fees = dec_from_str(&fees_s)?;
        let fee_bps = dec_from_str(&fee_bps_s)?;
        let slippage_bps = dec_from_str(&slip_bps_s)?;

        let mut pos_stmt = self
            .conn
            .prepare(
                "SELECT symbol, qty, avg_entry_price, last_mark_price, updated_at_ms
                 FROM paper_positions ORDER BY symbol ASC",
            )
            .map_err(err)?;
        let pos_rows = pos_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;

        let mut positions = Vec::with_capacity(pos_rows.len());
        let mut total_unrealized = Decimal::ZERO;
        let mut total_position_value = Decimal::ZERO;
        for (symbol, qty_s, entry_s, mark_s, pos_updated) in pos_rows {
            let qty = dec_from_str(&qty_s)?;
            if qty == Decimal::ZERO {
                continue;
            }
            let entry = dec_from_str(&entry_s)?;
            let mark = dec_from_str(&mark_s)?;
            let unrealized = (mark - entry) * qty;
            let notional = (qty * mark).abs();
            total_unrealized += unrealized;
            total_position_value += qty * mark;
            positions.push(PaperPosition {
                symbol,
                qty: dec_to_f64(qty),
                avg_entry_price: dec_to_f64(entry),
                last_mark_price: dec_to_f64(mark),
                unrealized_pnl: dec_to_f64(unrealized),
                notional_usd: dec_to_f64(notional),
                updated_at_ms: pos_updated.max(0) as u64,
            });
        }
        // Equity = cash + signed position mark value (cash already reflects proceeds/cost of opens/shorts).
        let equity = cash + total_position_value;

        let mut ord_stmt = self
            .conn
            .prepare(
                "SELECT id, symbol, side, order_type, qty, limit_price, status, filled_qty, avg_fill_price, created_at_ms, updated_at_ms
                 FROM paper_orders WHERE status = 'working' ORDER BY created_at_ms DESC",
            )
            .map_err(err)?;
        let open_orders = ord_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, i64>(9)?,
                    r.get::<_, i64>(10)?,
                ))
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?
            .into_iter()
            .map(|(id, symbol, side, order_type, qty, lp, status, fq, afp, c_ms, u_ms)| {
                Ok(PaperOrder {
                    id,
                    symbol,
                    side,
                    order_type,
                    qty: dec_to_f64(dec_from_str(&qty)?),
                    limit_price: lp.as_deref().map(dec_from_str).transpose()?.map(dec_to_f64),
                    status,
                    filled_qty: dec_to_f64(dec_from_str(&fq)?),
                    avg_fill_price: afp.as_deref().map(dec_from_str).transpose()?.map(dec_to_f64),
                    created_at_ms: c_ms.max(0) as u64,
                    updated_at_ms: u_ms.max(0) as u64,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;

        let mut fill_stmt = self
            .conn
            .prepare(
                "SELECT id, order_id, symbol, side, qty, price, fee, realized_pnl, filled_at_ms
                 FROM paper_fills ORDER BY filled_at_ms DESC, rowid DESC LIMIT ?1",
            )
            .map_err(err)?;
        let fills = fill_stmt
            .query_map([MAX_FILL_HISTORY], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, i64>(8)?,
                ))
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?
            .into_iter()
            .map(|(id, order_id, symbol, side, qty, price, fee, pnl, ts)| {
                Ok(PaperFill {
                    id,
                    order_id,
                    symbol,
                    side,
                    qty: dec_to_f64(dec_from_str(&qty)?),
                    price: dec_to_f64(dec_from_str(&price)?),
                    fee: dec_to_f64(dec_from_str(&fee)?),
                    realized_pnl: dec_to_f64(dec_from_str(&pnl)?),
                    filled_at_ms: ts.max(0) as u64,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;

        Ok(PaperAccountState {
            mode: "paper".to_string(),
            cash: dec_to_f64(cash),
            equity: dec_to_f64(equity),
            unrealized_pnl: dec_to_f64(total_unrealized),
            realized_pnl: dec_to_f64(realized_pnl),
            total_fees: dec_to_f64(total_fees),
            kill_switch: kill_int != 0,
            fee_bps: dec_to_f64(fee_bps),
            slippage_bps: dec_to_f64(slippage_bps),
            positions,
            open_orders,
            fills,
            updated_at_ms: updated_ms.max(0) as u64,
        })
    }

    pub fn place_order(&mut self, req: PlacePaperOrderRequest) -> Result<PaperOrderOutcome, String> {
        let symbol = normalize_symbol(&req.symbol)?;
        let side = match req.side.trim().to_ascii_lowercase().as_str() {
            "buy" => "buy",
            "sell" => "sell",
            other => return Err(format!("Unsupported paper side '{other}'")),
        };
        let order_type = match req.order_type.trim().to_ascii_lowercase().as_str() {
            "market" => "market",
            "limit" => "limit",
            other => return Err(format!("Unsupported paper order type '{other}'")),
        };
        let qty = dec_from_f64(req.qty, "Order quantity")?;
        let current_price = dec_from_f64(req.current_price, "Reference price")?;
        let limit_price = match (order_type, req.limit_price) {
            ("limit", Some(p)) => Some(dec_from_f64(p, "Limit price")?),
            ("limit", None) => return Err("Limit price is required for limit orders".into()),
            _ => None,
        };
        let check_price = limit_price.unwrap_or(current_price);
        let max_notional = dec_from_str(MAX_ORDER_NOTIONAL)?;
        if qty * check_price > max_notional {
            return Err(format!(
                "Paper order notional exceeds ${} single-order risk limit",
                MAX_ORDER_NOTIONAL
            ));
        }

        let ts_ms = req.ts_ms.unwrap_or_else(now_ms);
        let order_id = format!("po-{ts_ms}-{:x}", std::time::Instant::now().elapsed().as_nanos() ^ (ts_ms as u128));
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;

        let (kill_int, slip_bps_s): (i64, String) = tx
            .query_row(
                "SELECT kill_switch, slippage_bps FROM paper_account WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(err)?;
        if kill_int != 0 {
            return Err("Paper kill switch is engaged; disable it before placing orders".into());
        }
        let slippage_bps = dec_from_str(&slip_bps_s)?;

        let should_fill_now = match (order_type, limit_price, side) {
            ("market", _, _) => true,
            ("limit", Some(lp), "buy") => lp >= current_price,
            ("limit", Some(lp), "sell") => lp <= current_price,
            _ => false,
        };

        let fill_price = if should_fill_now {
            let slip = slippage_bps / Decimal::from(10_000);
            let raw = if side == "buy" {
                current_price * (Decimal::ONE + slip)
            } else {
                current_price * (Decimal::ONE - slip)
            };
            let adjusted = raw.round_dp(8).normalize();
            if order_type == "limit" {
                if let Some(lp) = limit_price {
                    if side == "buy" {
                        adjusted.min(lp)
                    } else {
                        adjusted.max(lp)
                    }
                } else {
                    adjusted
                }
            } else {
                adjusted
            }
        } else {
            current_price
        };

        let status = if should_fill_now { "filled" } else { "working" };
        let filled_qty = if should_fill_now { qty } else { Decimal::ZERO };
        let avg_fill = if should_fill_now { Some(fill_price) } else { None };

        // Make order_id unique even inside tight loops.
        let count_existing: i64 = tx
            .query_row("SELECT count(*) FROM paper_orders", [], |r| r.get(0))
            .map_err(err)?;
        let final_order_id = format!("{order_id}-{count_existing}");

        tx.execute(
            "INSERT INTO paper_orders(id, symbol, side, order_type, qty, limit_price, status, filled_qty, avg_fill_price, created_at_ms, updated_at_ms)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                final_order_id,
                symbol,
                side,
                order_type,
                qty.to_string(),
                limit_price.map(|p| p.to_string()),
                status,
                filled_qty.to_string(),
                avg_fill.map(|p| p.to_string()),
                ts_ms as i64
            ],
        )
        .map_err(err)?;

        let mut fills = Vec::new();
        if should_fill_now {
            let fill = apply_fill_tx(&tx, &final_order_id, &symbol, side, qty, fill_price, ts_ms)?;
            fills.push(fill);
        }
        tx.commit().map_err(err)?;

        let order = PaperOrder {
            id: final_order_id,
            symbol,
            side: side.to_string(),
            order_type: order_type.to_string(),
            qty: dec_to_f64(qty),
            limit_price: limit_price.map(dec_to_f64),
            status: status.to_string(),
            filled_qty: dec_to_f64(filled_qty),
            avg_fill_price: avg_fill.map(dec_to_f64),
            created_at_ms: ts_ms,
            updated_at_ms: ts_ms,
        };
        Ok(PaperOrderOutcome {
            order,
            fills,
            state: self.snapshot()?,
        })
    }

    pub fn on_price_tick(
        &mut self,
        symbol: &str,
        bid: f64,
        ask: f64,
        ts_ms: u64,
    ) -> Result<PaperTickOutcome, String> {
        let sym = normalize_symbol(symbol)?;
        let bid_d = dec_from_f64(bid, "Bid price")?;
        let ask_d = dec_from_f64(ask, "Ask price")?;
        if ask_d < bid_d {
            return Err("Ask price cannot be below bid price".into());
        }
        let mid_d = ((bid_d + ask_d) / Decimal::from(2)).round_dp(8).normalize();

        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;

        tx.execute(
            "UPDATE paper_positions SET last_mark_price=?1, updated_at_ms=?2 WHERE symbol=?3",
            params![mid_d.to_string(), ts_ms as i64, sym],
        )
        .map_err(err)?;

        let kill_int: i64 = tx
            .query_row("SELECT kill_switch FROM paper_account WHERE id=1", [], |r| r.get(0))
            .map_err(err)?;

        let mut fills = Vec::new();
        if kill_int == 0 {
            let working: Vec<(String, String, String, String)> = {
                let mut stmt = tx
                    .prepare(
                        "SELECT id, side, qty, limit_price FROM paper_orders
                         WHERE symbol=?1 AND status='working' AND order_type='limit'
                         ORDER BY created_at_ms ASC",
                    )
                    .map_err(err)?;
                let collected = stmt
                    .query_map([&sym], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    })
                    .map_err(err)?
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .map_err(err)?;
                collected
            };

            for (order_id, side, qty_s, lp_s) in working {
                let qty = dec_from_str(&qty_s)?;
                let limit_price = dec_from_str(&lp_s)?;
                let crossed = match side.as_str() {
                    "buy" => limit_price >= ask_d,
                    "sell" => limit_price <= bid_d,
                    _ => false,
                };
                if !crossed {
                    continue;
                }
                let exec_price = if side == "buy" {
                    ask_d.min(limit_price)
                } else {
                    bid_d.max(limit_price)
                };
                tx.execute(
                    "UPDATE paper_orders SET status='filled', filled_qty=?1, avg_fill_price=?2, updated_at_ms=?3 WHERE id=?4",
                    params![qty.to_string(), exec_price.to_string(), ts_ms as i64, order_id],
                )
                .map_err(err)?;
                fills.push(apply_fill_tx(&tx, &order_id, &sym, &side, qty, exec_price, ts_ms)?);
            }
        }

        tx.commit().map_err(err)?;
        Ok(PaperTickOutcome {
            filled_count: fills.len(),
            fills,
            state: self.snapshot()?,
        })
    }

    pub fn cancel_order(&mut self, order_id: &str) -> Result<bool, String> {
        let changed = self
            .conn
            .execute(
                "UPDATE paper_orders SET status='cancelled', updated_at_ms=?1 WHERE id=?2 AND status='working'",
                params![now_ms() as i64, order_id],
            )
            .map_err(err)?;
        Ok(changed > 0)
    }

    pub fn flatten_position(
        &mut self,
        symbol: &str,
        price: f64,
        ts_ms: Option<u64>,
    ) -> Result<PaperAccountState, String> {
        let sym = normalize_symbol(symbol)?;
        let current_qty: Option<String> = self
            .conn
            .query_row(
                "SELECT qty FROM paper_positions WHERE symbol=?1",
                [&sym],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let Some(qty_s) = current_qty else {
            return self.snapshot();
        };
        let qty = dec_from_str(&qty_s)?;
        if qty == Decimal::ZERO {
            return self.snapshot();
        }
        let side = if qty > Decimal::ZERO { "sell" } else { "buy" };
        let outcome = self.place_order(PlacePaperOrderRequest {
            symbol: sym,
            side: side.to_string(),
            order_type: "market".to_string(),
            qty: dec_to_f64(qty.abs()),
            limit_price: None,
            current_price: price,
            ts_ms,
        })?;
        Ok(outcome.state)
    }

    pub fn set_kill_switch(&mut self, engaged: bool) -> Result<PaperAccountState, String> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let ts = now_ms() as i64;
        tx.execute(
            "UPDATE paper_account SET kill_switch=?1, updated_at_ms=?2 WHERE id=1",
            params![i64::from(engaged), ts],
        )
        .map_err(err)?;
        if engaged {
            tx.execute(
                "UPDATE paper_orders SET status='cancelled', updated_at_ms=?1 WHERE status='working'",
                [ts],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
        self.snapshot()
    }

    pub fn reset_account(&mut self, initial_cash: Option<f64>) -> Result<PaperAccountState, String> {
        let cash = match initial_cash {
            Some(c) => dec_from_f64(c, "Initial cash")?,
            None => dec_from_str(DEFAULT_INITIAL_CASH)?,
        };
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        tx.execute("DELETE FROM paper_fills", []).map_err(err)?;
        tx.execute("DELETE FROM paper_orders", []).map_err(err)?;
        tx.execute("DELETE FROM paper_positions", []).map_err(err)?;
        tx.execute(
            "UPDATE paper_account SET cash=?1, realized_pnl='0', total_fees='0', kill_switch=0, updated_at_ms=?2 WHERE id=1",
            params![cash.to_string(), now_ms() as i64],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        self.snapshot()
    }
}

fn apply_fill_tx(
    tx: &rusqlite::Transaction<'_>,
    order_id: &str,
    symbol: &str,
    side: &str,
    qty: Decimal,
    price: Decimal,
    ts_ms: u64,
) -> Result<PaperFill, String> {
    let (cash_s, realized_s, fees_s, fee_bps_s): (String, String, String, String) = tx
        .query_row(
            "SELECT cash, realized_pnl, total_fees, fee_bps FROM paper_account WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(err)?;
    let mut cash = dec_from_str(&cash_s)?;
    let mut realized_total = dec_from_str(&realized_s)?;
    let mut total_fees = dec_from_str(&fees_s)?;
    let fee_bps = dec_from_str(&fee_bps_s)?;

    let notional = qty * price;
    let fee = (notional * fee_bps / Decimal::from(10_000)).round_dp(8);

    let signed_delta = if side == "buy" { qty } else { -qty };
    let existing: Option<(String, String)> = tx
        .query_row(
            "SELECT qty, avg_entry_price FROM paper_positions WHERE symbol=?1",
            [symbol],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;

    let (old_qty, old_entry) = match existing {
        Some((q_s, e_s)) => (dec_from_str(&q_s)?, dec_from_str(&e_s)?),
        None => (Decimal::ZERO, Decimal::ZERO),
    };

    let new_qty = old_qty + signed_delta;
    let mut fill_realized = Decimal::ZERO;
    let new_entry = if old_qty == Decimal::ZERO || (old_qty > Decimal::ZERO) == (signed_delta > Decimal::ZERO) {
        // Opening or adding to the same side.
        let total_cost = (old_qty.abs() * old_entry) + (qty * price);
        (total_cost / new_qty.abs()).round_dp(8).normalize()
    } else {
        // Reducing, closing, or flipping.
        let closed_qty = old_qty.abs().min(qty);
        let dir = if old_qty > Decimal::ZERO {
            Decimal::ONE
        } else {
            -Decimal::ONE
        };
        fill_realized = ((price - old_entry) * closed_qty * dir).round_dp(8).normalize();
        if new_qty == Decimal::ZERO {
            Decimal::ZERO
        } else if (new_qty > Decimal::ZERO) != (old_qty > Decimal::ZERO) {
            price
        } else {
            old_entry
        }
    };

    if side == "buy" {
        cash = cash - notional - fee;
    } else {
        cash = cash + notional - fee;
    }
    realized_total += fill_realized;
    total_fees += fee;

    if new_qty == Decimal::ZERO {
        tx.execute("DELETE FROM paper_positions WHERE symbol=?1", [symbol])
            .map_err(err)?;
    } else {
        tx.execute(
            "INSERT INTO paper_positions(symbol, qty, avg_entry_price, last_mark_price, updated_at_ms)
             VALUES(?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(symbol) DO UPDATE SET
               qty=excluded.qty,
               avg_entry_price=excluded.avg_entry_price,
               last_mark_price=excluded.last_mark_price,
               updated_at_ms=excluded.updated_at_ms",
            params![
                symbol,
                new_qty.to_string(),
                new_entry.to_string(),
                price.to_string(),
                ts_ms as i64
            ],
        )
        .map_err(err)?;
    }

    tx.execute(
        "UPDATE paper_account SET cash=?1, realized_pnl=?2, total_fees=?3, updated_at_ms=?4 WHERE id=1",
        params![
            cash.to_string(),
            realized_total.to_string(),
            total_fees.to_string(),
            ts_ms as i64
        ],
    )
    .map_err(err)?;

    let fill_count: i64 = tx
        .query_row("SELECT count(*) FROM paper_fills", [], |r| r.get(0))
        .map_err(err)?;
    let fill_id = format!("pf-{ts_ms}-{fill_count}");
    tx.execute(
        "INSERT INTO paper_fills(id, order_id, symbol, side, qty, price, fee, realized_pnl, filled_at_ms)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            fill_id,
            order_id,
            symbol,
            side,
            qty.to_string(),
            price.to_string(),
            fee.to_string(),
            fill_realized.to_string(),
            ts_ms as i64
        ],
    )
    .map_err(err)?;

    Ok(PaperFill {
        id: fill_id,
        order_id: order_id.to_string(),
        symbol: symbol.to_string(),
        side: side.to_string(),
        qty: dec_to_f64(qty),
        price: dec_to_f64(price),
        fee: dec_to_f64(fee),
        realized_pnl: dec_to_f64(fill_realized),
        filled_at_ms: ts_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn market_buy_sell_short_and_realized_pnl_are_exact() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = PaperStore::open(dir.path()).unwrap();

        let buy = store
            .place_order(PlacePaperOrderRequest {
                symbol: "BTC_USDT".into(),
                side: "buy".into(),
                order_type: "market".into(),
                qty: 0.1,
                limit_price: None,
                current_price: 50_000.0,
                ts_ms: Some(1_000),
            })
            .unwrap();
        assert_eq!(buy.order.status, "filled");
        assert_eq!(buy.state.positions.len(), 1);
        assert_eq!(buy.state.positions[0].symbol, "BTCUSDT");

        let sell = store
            .place_order(PlacePaperOrderRequest {
                symbol: "BTCUSDT".into(),
                side: "sell".into(),
                order_type: "market".into(),
                qty: 0.2,
                limit_price: None,
                current_price: 55_000.0,
                ts_ms: Some(2_000),
            })
            .unwrap();
        assert!(sell.state.realized_pnl > 480.0 && sell.state.realized_pnl < 510.0);
        // Flipped from +0.1 to -0.1 short.
        assert!((sell.state.positions[0].qty + 0.1).abs() < 1e-8);

        let flattened = store.flatten_position("BTCUSDT", 54_000.0, Some(3_000)).unwrap();
        assert!(flattened.positions.is_empty());
        assert!(flattened.realized_pnl > sell.state.realized_pnl);
    }

    #[test]
    fn limit_order_rests_until_tick_crosses_and_persists_across_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = PaperStore::open(dir.path()).unwrap();
        let placed = store
            .place_order(PlacePaperOrderRequest {
                symbol: "ETHUSDT".into(),
                side: "buy".into(),
                order_type: "limit".into(),
                qty: 1.0,
                limit_price: Some(2_900.0),
                current_price: 3_000.0,
                ts_ms: Some(1_000),
            })
            .unwrap();
        assert_eq!(placed.order.status, "working");
        assert_eq!(placed.state.open_orders.len(), 1);

        drop(store);
        let mut reopened = PaperStore::open(dir.path()).unwrap();
        let miss = reopened.on_price_tick("ETHUSDT", 2_950.0, 2_955.0, 2_000).unwrap();
        assert_eq!(miss.filled_count, 0);

        let hit = reopened.on_price_tick("ETHUSDT", 2_890.0, 2_895.0, 3_000).unwrap();
        assert_eq!(hit.filled_count, 1);
        assert!(hit.state.open_orders.is_empty());
        assert_eq!(hit.state.positions.len(), 1);
    }

    #[test]
    fn kill_switch_cancels_working_orders_and_blocks_new_orders() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = PaperStore::open(dir.path()).unwrap();
        store
            .place_order(PlacePaperOrderRequest {
                symbol: "SOLUSDT".into(),
                side: "buy".into(),
                order_type: "limit".into(),
                qty: 2.0,
                limit_price: Some(120.0),
                current_price: 150.0,
                ts_ms: Some(1_000),
            })
            .unwrap();
        let killed = store.set_kill_switch(true).unwrap();
        assert!(killed.kill_switch);
        assert!(killed.open_orders.is_empty());

        let rejected = store.place_order(PlacePaperOrderRequest {
            symbol: "SOLUSDT".into(),
            side: "buy".into(),
            order_type: "market".into(),
            qty: 1.0,
            limit_price: None,
            current_price: 150.0,
            ts_ms: Some(2_000),
        });
        assert!(rejected.is_err());

        let reset = store.reset_account(Some(25_000.0)).unwrap();
        assert!(!reset.kill_switch);
        assert!((reset.cash - 25_000.0).abs() < 1e-6);
    }
}

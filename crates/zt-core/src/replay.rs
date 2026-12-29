#![forbid(unsafe_code)]

//! Shared deterministic replay cursor synchronizing candles, footprint, L2 DOM, and tape.
//!
//! One cursor owns the canonical ordering `(available_at_ns, original_index)` and emits
//! synchronized [`ReplayFrameView`] snapshots with periodic checkpoints for O(stride)
//! forward and backward seeking.

use std::collections::{BTreeMap, VecDeque};

use zt_protocol::{
    AggressorSide, Bar, DataStatus, NormalizedEvent, TradeEvent,
};
use zt_storage::content_hash;

use crate::order_book::{BookSnapshot, BookTransition, OrderBookStateMachine, VenueBookRules};
use crate::{BarAggregator, EngineEvent};

const MAX_RECENT_TAPE: usize = 64;
const IMBALANCE_RATIO: i128 = 3;
const STACKED_MIN_RUN: usize = 3;

/// Session-level integrity flag surfaced alongside every replayed frame.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReplayIntegrity {
    /// No gaps or recorder drops occurred up to the current cursor position.
    Verified,
    /// One or more sequence, checksum, crossed-book, or explicit gap events occurred.
    Gap,
    /// Source recording reported saturation/overload and cannot be certified.
    Incomplete,
}

/// Aggregated footprint statistics at one integer price tick within the active bar.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FootprintLevelSummary {
    /// Integer price tick.
    pub price_ticks: i64,
    /// Aggressor sell volume hitting resting bids.
    pub bid_volume: i64,
    /// Aggressor buy volume lifting resting asks.
    pub ask_volume: i64,
    /// Net level delta (`ask_volume - bid_volume`).
    pub delta: i64,
    /// True when diagonal buy imbalance (`ask(p) >= 3 * bid(p - 1)`) triggered.
    pub buy_imbalance: bool,
    /// True when diagonal sell imbalance (`bid(p) >= 3 * ask(p + 1)`) triggered.
    pub sell_imbalance: bool,
}

/// Footprint summary for the active candle at the current replay cursor position.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplayFootprintBar {
    /// Inclusive bar open timestamp in UTC nanoseconds.
    pub open_time_ns: u64,
    /// Bar duration in nanoseconds.
    pub interval_ns: u64,
    /// Point-of-control integer tick (highest total volume level).
    pub poc_price_ticks: Option<i64>,
    /// Total observed volume across all levels in the bar.
    pub total_volume: i64,
    /// Net delta (`total_ask - total_bid`) across all levels in the bar.
    pub net_delta: i64,
    /// True when at least three consecutive levels show buy imbalance.
    pub stacked_buy_imbalance: bool,
    /// True when at least three consecutive levels show sell imbalance.
    pub stacked_sell_imbalance: bool,
    /// Ascending price-tick footprint levels.
    pub levels: Vec<FootprintLevelSummary>,
}

/// Synchronized state across DOM, candle chart, footprint, and tape at one cursor position.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplayFrameView {
    /// Number of events applied (`0..=total_events`).
    pub cursor_index: usize,
    /// Total events loaded into this cursor.
    pub total_events: usize,
    /// Local availability timestamp of the most recently applied event (`0` before start).
    pub available_at_ns: u64,
    /// Current session integrity status.
    pub integrity: ReplayIntegrity,
    /// Cumulative gaps encountered up to `cursor_index`.
    pub gap_count: u64,
    /// Reconstructed bounded L2 order-book snapshot.
    pub book: BookSnapshot,
    /// Active candle derived from observed trades.
    pub active_bar: Option<Bar>,
    /// Number of closed candles observed prior to `active_bar`.
    pub completed_bars_count: usize,
    /// Footprint bar aligned with `active_bar`.
    pub footprint: Option<ReplayFootprintBar>,
    /// Most recent observed trades (up to 64 entries, oldest-to-newest).
    pub recent_tape: Vec<TradeEvent>,
}

impl ReplayFrameView {
    /// Computes a deterministic FNV-1a digest over economic replay state
    /// (independent of venue-specific provider tags and native sequence numbers).
    #[must_use]
    pub fn state_digest(&self) -> u64 {
        let mut buf = Vec::with_capacity(512);
        self.write_economic_bytes(&mut buf);
        content_hash(&buf)
    }

    /// Computes a full provenance digest including provider tags and sequence numbers.
    #[must_use]
    pub fn full_digest(&self) -> u64 {
        let mut buf = Vec::with_capacity(768);
        self.write_economic_bytes(&mut buf);
        buf.extend_from_slice(&self.book.last_update_id.to_le_bytes());
        buf.extend_from_slice(&self.book.epoch.to_le_bytes());
        if let Some(bar) = self.active_bar {
            buf.extend_from_slice(&bar.last_sequence.to_le_bytes());
        }
        for trade in &self.recent_tape {
            buf.extend_from_slice(&trade.header.sequence.to_le_bytes());
            buf.extend_from_slice(&trade.header.stream_id.to_le_bytes());
        }
        content_hash(&buf)
    }

    fn write_economic_bytes(&self, buf: &mut Vec<u8>) {
        buf.extend_from_slice(&(self.cursor_index as u64).to_le_bytes());
        buf.extend_from_slice(&(self.total_events as u64).to_le_bytes());
        buf.extend_from_slice(&self.available_at_ns.to_le_bytes());
        buf.push(match self.integrity {
            ReplayIntegrity::Verified => 0,
            ReplayIntegrity::Gap => 1,
            ReplayIntegrity::Incomplete => 2,
        });
        buf.extend_from_slice(&self.gap_count.to_le_bytes());
        buf.extend_from_slice(&self.book.state_hash().to_le_bytes());
        buf.extend_from_slice(&(self.completed_bars_count as u64).to_le_bytes());
        match self.active_bar {
            None => buf.push(0),
            Some(bar) => {
                buf.push(1);
                buf.extend_from_slice(&bar.symbol_id.to_le_bytes());
                buf.extend_from_slice(&bar.open_time_ns.to_le_bytes());
                buf.extend_from_slice(&bar.interval_ns.to_le_bytes());
                buf.extend_from_slice(&bar.open_ticks.to_le_bytes());
                buf.extend_from_slice(&bar.high_ticks.to_le_bytes());
                buf.extend_from_slice(&bar.low_ticks.to_le_bytes());
                buf.extend_from_slice(&bar.close_ticks.to_le_bytes());
                buf.extend_from_slice(&bar.volume.to_le_bytes());
                buf.push(status_code(bar.data_status));
            }
        }
        match &self.footprint {
            None => buf.push(0),
            Some(fp) => {
                buf.push(1);
                buf.extend_from_slice(&fp.open_time_ns.to_le_bytes());
                buf.extend_from_slice(&fp.interval_ns.to_le_bytes());
                match fp.poc_price_ticks {
                    None => buf.push(0),
                    Some(poc) => {
                        buf.push(1);
                        buf.extend_from_slice(&poc.to_le_bytes());
                    }
                }
                buf.extend_from_slice(&fp.total_volume.to_le_bytes());
                buf.extend_from_slice(&fp.net_delta.to_le_bytes());
                buf.push(u8::from(fp.stacked_buy_imbalance));
                buf.push(u8::from(fp.stacked_sell_imbalance));
                buf.extend_from_slice(&(fp.levels.len() as u64).to_le_bytes());
                for level in &fp.levels {
                    buf.extend_from_slice(&level.price_ticks.to_le_bytes());
                    buf.extend_from_slice(&level.bid_volume.to_le_bytes());
                    buf.extend_from_slice(&level.ask_volume.to_le_bytes());
                    buf.extend_from_slice(&level.delta.to_le_bytes());
                    buf.push(u8::from(level.buy_imbalance));
                    buf.push(u8::from(level.sell_imbalance));
                }
            }
        }
        buf.extend_from_slice(&(self.recent_tape.len() as u64).to_le_bytes());
        for trade in &self.recent_tape {
            buf.extend_from_slice(&trade.symbol_id.to_le_bytes());
            buf.extend_from_slice(&trade.timestamp_ns.to_le_bytes());
            buf.extend_from_slice(&trade.price_ticks.to_le_bytes());
            buf.extend_from_slice(&trade.quantity.to_le_bytes());
            buf.push(match trade.aggressor_side {
                AggressorSide::Unknown => 0,
                AggressorSide::Buy => 1,
                AggressorSide::Sell => 2,
            });
        }
    }
}

#[derive(Clone, Debug)]
struct FootprintAcc {
    open_time_ns: u64,
    interval_ns: u64,
    levels: BTreeMap<i64, (i64, i64)>,
}

impl FootprintAcc {
    fn new(open_time_ns: u64, interval_ns: u64) -> Self {
        Self {
            open_time_ns,
            interval_ns,
            levels: BTreeMap::new(),
        }
    }

    fn record_trade(&mut self, trade: &TradeEvent) {
        let entry = self.levels.entry(trade.price_ticks).or_insert((0, 0));
        match trade.aggressor_side {
            AggressorSide::Sell => entry.0 = entry.0.saturating_add(trade.quantity),
            AggressorSide::Buy => entry.1 = entry.1.saturating_add(trade.quantity),
            AggressorSide::Unknown => {}
        }
    }

    fn summarize(&self) -> ReplayFootprintBar {
        let mut levels = Vec::with_capacity(self.levels.len());
        let raw: Vec<(i64, i64, i64)> = self
            .levels
            .iter()
            .map(|(&price, &(bid, ask))| (price, bid, ask))
            .collect();

        let mut total_volume = 0_i64;
        let mut net_delta = 0_i64;
        let mut poc_price_ticks = None;
        let mut poc_volume = -1_i64;
        let mut buy_run = 0_usize;
        let mut sell_run = 0_usize;
        let mut stacked_buy_imbalance = false;
        let mut stacked_sell_imbalance = false;

        for idx in 0..raw.len() {
            let (price, bid, ask) = raw[idx];
            let vol = bid.saturating_add(ask);
            let delta = ask.saturating_sub(bid);
            total_volume = total_volume.saturating_add(vol);
            net_delta = net_delta.saturating_add(delta);
            if vol > poc_volume {
                poc_volume = vol;
                poc_price_ticks = Some(price);
            }

            let buy_imbalance = idx > 0
                && raw[idx - 1].0 == price.saturating_sub(1)
                && ask > 0
                && i128::from(ask) >= IMBALANCE_RATIO * i128::from(raw[idx - 1].1);
            let sell_imbalance = idx + 1 < raw.len()
                && raw[idx + 1].0 == price.saturating_add(1)
                && bid > 0
                && i128::from(bid) >= IMBALANCE_RATIO * i128::from(raw[idx + 1].2);

            if buy_imbalance {
                buy_run += 1;
                if buy_run >= STACKED_MIN_RUN {
                    stacked_buy_imbalance = true;
                }
            } else {
                buy_run = 0;
            }
            if sell_imbalance {
                sell_run += 1;
                if sell_run >= STACKED_MIN_RUN {
                    stacked_sell_imbalance = true;
                }
            } else {
                sell_run = 0;
            }

            levels.push(FootprintLevelSummary {
                price_ticks: price,
                bid_volume: bid,
                ask_volume: ask,
                delta,
                buy_imbalance,
                sell_imbalance,
            });
        }

        ReplayFootprintBar {
            open_time_ns: self.open_time_ns,
            interval_ns: self.interval_ns,
            poc_price_ticks,
            total_volume,
            net_delta,
            stacked_buy_imbalance,
            stacked_sell_imbalance,
            levels,
        }
    }
}

#[derive(Clone, Debug)]
struct ReplayEngineState {
    book: OrderBookStateMachine,
    bars: BarAggregator,
    interval_ns: u64,
    completed_bars_count: usize,
    footprint: Option<FootprintAcc>,
    recent_tape: VecDeque<TradeEvent>,
    integrity: ReplayIntegrity,
    gap_count: u64,
    available_at_ns: u64,
    cursor_index: usize,
}

impl ReplayEngineState {
    fn new(rules: VenueBookRules, interval_ns: u64, max_book_levels: usize, incomplete: bool) -> Self {
        Self {
            book: OrderBookStateMachine::new(rules, max_book_levels),
            bars: BarAggregator::new(interval_ns.max(1)),
            interval_ns: interval_ns.max(1),
            completed_bars_count: 0,
            footprint: None,
            recent_tape: VecDeque::with_capacity(MAX_RECENT_TAPE),
            integrity: if incomplete {
                ReplayIntegrity::Incomplete
            } else {
                ReplayIntegrity::Verified
            },
            gap_count: 0,
            available_at_ns: 0,
            cursor_index: 0,
        }
    }

    fn apply(&mut self, event: &NormalizedEvent) {
        self.available_at_ns = event.available_at_ns();
        self.cursor_index = self.cursor_index.saturating_add(1);
        match event {
            NormalizedEvent::Trade(trade) => {
                let start = trade.timestamp_ns - (trade.timestamp_ns % self.interval_ns);
                let result = self.bars.ingest(trade, self.integrity == ReplayIntegrity::Gap);
                if matches!(result, EngineEvent::Completed(_)) {
                    self.completed_bars_count = self.completed_bars_count.saturating_add(1);
                    self.footprint = Some(FootprintAcc::new(start, self.interval_ns));
                } else if self.footprint.is_none()
                    && !matches!(result, EngineEvent::OutOfOrder | EngineEvent::Rejected(_))
                {
                    self.footprint = Some(FootprintAcc::new(start, self.interval_ns));
                }
                if !matches!(result, EngineEvent::OutOfOrder | EngineEvent::Rejected(_)) {
                    if let Some(fp) = self.footprint.as_mut() {
                        if fp.open_time_ns == start {
                            fp.record_trade(trade);
                        }
                    }
                }
                if self.recent_tape.len() == MAX_RECENT_TAPE {
                    self.recent_tape.pop_front();
                }
                self.recent_tape.push_back(*trade);
            }
            NormalizedEvent::DepthSnapshot(snapshot) => {
                if let BookTransition::GapArchived(_) = self.book.apply_snapshot(snapshot) {
                    self.mark_gap();
                }
            }
            NormalizedEvent::DepthDelta(delta) => {
                if let BookTransition::GapArchived(_) = self.book.apply_delta(delta) {
                    self.mark_gap();
                }
            }
            NormalizedEvent::Gap(gap) => {
                self.book.force_gap(
                    gap.header,
                    gap.symbol_id,
                    gap.timestamp_ns,
                    gap.available_at_ns,
                    gap.connection_epoch,
                    gap.expected_sequence,
                    gap.observed_sequence,
                    gap.reason,
                );
                self.mark_gap();
            }
        }
    }

    fn mark_gap(&mut self) {
        self.gap_count = self.gap_count.saturating_add(1);
        if self.integrity != ReplayIntegrity::Incomplete {
            self.integrity = ReplayIntegrity::Gap;
        }
    }

    fn view(&self, total_events: usize) -> ReplayFrameView {
        ReplayFrameView {
            cursor_index: self.cursor_index,
            total_events,
            available_at_ns: self.available_at_ns,
            integrity: self.integrity,
            gap_count: self.gap_count,
            book: self.book.snapshot(),
            active_bar: self.bars.active(),
            completed_bars_count: self.completed_bars_count,
            footprint: self.footprint.as_ref().map(FootprintAcc::summarize),
            recent_tape: self.recent_tape.iter().copied().collect(),
        }
    }
}

/// Shared deterministic replay cursor with checkpointed forward and backward seeking.
pub struct EventReplayCursor {
    events: Vec<NormalizedEvent>,
    checkpoint_stride: usize,
    checkpoints: Vec<ReplayEngineState>,
    state: ReplayEngineState,
}

impl EventReplayCursor {
    /// Builds a replay cursor sorted stably by `(available_at_ns, original_index)`.
    #[must_use]
    pub fn new(
        rules: VenueBookRules,
        interval_ns: u64,
        max_book_levels: usize,
        checkpoint_stride: usize,
        events: Vec<NormalizedEvent>,
        incomplete_source: bool,
    ) -> Self {
        let mut indexed: Vec<(usize, NormalizedEvent)> = events.into_iter().enumerate().collect();
        indexed.sort_by_key(|(orig, ev)| (ev.available_at_ns(), *orig));
        let ordered: Vec<NormalizedEvent> = indexed.into_iter().map(|(_, ev)| ev).collect();
        let stride = checkpoint_stride.max(1);
        let initial = ReplayEngineState::new(rules, interval_ns, max_book_levels, incomplete_source);
        Self {
            events: ordered,
            checkpoint_stride: stride,
            checkpoints: vec![initial.clone()],
            state: initial,
        }
    }

    /// Returns the total number of events managed by this cursor.
    #[must_use]
    pub fn total_events(&self) -> usize {
        self.events.len()
    }

    /// Returns the current synchronized view across DOM, candles, footprint, and tape.
    #[must_use]
    pub fn view(&self) -> ReplayFrameView {
        self.state.view(self.events.len())
    }

    /// Advances the cursor by exactly one event, returning `None` at the end of the session.
    pub fn step(&mut self) -> Option<ReplayFrameView> {
        let idx = self.state.cursor_index;
        if idx >= self.events.len() {
            return None;
        }
        self.state.apply(&self.events[idx]);
        self.maybe_cache_checkpoint();
        Some(self.view())
    }

    /// Advances up to `count` events and returns the resulting synchronized view.
    pub fn step_n(&mut self, count: usize) -> ReplayFrameView {
        let target = self
            .state
            .cursor_index
            .saturating_add(count)
            .min(self.events.len());
        while self.state.cursor_index < target {
            let idx = self.state.cursor_index;
            self.state.apply(&self.events[idx]);
            self.maybe_cache_checkpoint();
        }
        self.view()
    }

    /// Advances forward through all events whose `available_at_ns <= target_available_ns`.
    pub fn advance_to(&mut self, target_available_ns: u64) -> ReplayFrameView {
        while self.state.cursor_index < self.events.len()
            && self.events[self.state.cursor_index].available_at_ns() <= target_available_ns
        {
            let idx = self.state.cursor_index;
            self.state.apply(&self.events[idx]);
            self.maybe_cache_checkpoint();
        }
        self.view()
    }

    /// Seeks deterministically (forward or backward) to `event_index` (`0..=total_events`).
    pub fn seek(&mut self, event_index: usize) -> ReplayFrameView {
        let target = event_index.min(self.events.len());
        if target < self.state.cursor_index {
            let cp_slot = (target / self.checkpoint_stride).min(self.checkpoints.len() - 1);
            self.state = self.checkpoints[cp_slot].clone();
        } else {
            let highest_cp_slot = (target / self.checkpoint_stride).min(self.checkpoints.len() - 1);
            let highest_cp_index = self.checkpoints[highest_cp_slot].cursor_index;
            if highest_cp_index > self.state.cursor_index {
                self.state = self.checkpoints[highest_cp_slot].clone();
            }
        }
        while self.state.cursor_index < target {
            let idx = self.state.cursor_index;
            self.state.apply(&self.events[idx]);
            self.maybe_cache_checkpoint();
        }
        self.view()
    }

    /// Seeks deterministically to the last event with `available_at_ns <= target_available_ns`.
    pub fn seek_time(&mut self, target_available_ns: u64) -> ReplayFrameView {
        let target_index = self
            .events
            .partition_point(|event| event.available_at_ns() <= target_available_ns);
        self.seek(target_index)
    }

    /// Resets the cursor back to position `0` (before any events have been applied).
    pub fn reset(&mut self) -> ReplayFrameView {
        self.state = self.checkpoints[0].clone();
        self.view()
    }

    fn maybe_cache_checkpoint(&mut self) {
        let idx = self.state.cursor_index;
        if idx % self.checkpoint_stride == 0 {
            let slot = idx / self.checkpoint_stride;
            if slot == self.checkpoints.len() {
                self.checkpoints.push(self.state.clone());
            }
        }
    }
}

fn status_code(status: DataStatus) -> u8 {
    match status {
        DataStatus::Live => 0,
        DataStatus::Stale => 1,
        DataStatus::Gap => 2,
        DataStatus::Unavailable => 3,
    }
}

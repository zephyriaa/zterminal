#![forbid(unsafe_code)]

//! Canonical binary event journal, bounded recorder, rolling retention, and portable bundles.
//!
//! Uses only standard-library codecs and [`zt_storage::content_hash`] (FNV-1a) with zero
//! external dependencies. Every overload or gap marks session provenance explicitly and
//! withholds `replay_certified` so downstream consumers never mistake incomplete captures
//! for certified history.

use zt_protocol::{
    AggressorSide, DataStatus, DepthDeltaEvent, DepthSnapshotEvent, Environment, EventHeader,
    GapEvent, GapReason, NormalizedEvent, PriceLevel, Provider, TradeEvent,
};
use zt_storage::{content_hash, CacheBudget, CacheIndex, SegmentKey, SegmentStore, StorageError};

/// Magic header bytes for canonical ZTerminal event segments and bundles.
pub const EVENT_JOURNAL_MAGIC: &[u8; 4] = b"ZTEV";
/// Format version for canonical event segments and portable bundles.
pub const EVENT_JOURNAL_VERSION: u16 = 1;
/// Default hot ingest queue budget (`64 MiB`).
pub const DEFAULT_HOT_QUEUE_BYTES: usize = 64 * 1024 * 1024;
/// Upper bound on bid or ask levels permitted inside a single encoded event.
pub const MAX_LEVELS_PER_EVENT: usize = 4_096;
/// Upper bound on events permitted inside a single imported portable bundle.
pub const MAX_EVENTS_PER_BUNDLE: usize = 1_000_000;

/// Errors returned while encoding, decoding, persisting, or importing event journals.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum JournalError {
    /// Input bytes did not begin with [`EVENT_JOURNAL_MAGIC`].
    InvalidMagic,
    /// Encoded format version is unsupported by this build.
    UnsupportedVersion(u16),
    /// Input ended before the expected field or payload completed.
    UnexpectedEof,
    /// An enum tag or boolean byte was outside the valid range.
    InvalidTag,
    /// An event exceeded [`MAX_LEVELS_PER_EVENT`] or a bundle exceeded [`MAX_EVENTS_PER_BUNDLE`].
    LimitExceeded,
    /// Manifest hash, trailing bundle hash, or event count disagreed with decoded contents.
    CorruptBundle,
    /// Local segment persistence failed.
    Storage(String),
}

impl From<StorageError> for JournalError {
    fn from(value: StorageError) -> Self {
        Self::Storage(value.to_string())
    }
}

/// Session-level provenance manifest attached to exported immutable event bundles.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct EventSessionManifest {
    /// Bundle/manifest format version.
    pub version: u16,
    /// Primary provider associated with the recorded session.
    pub provider: Provider,
    /// Dictionary-backed symbol identifier.
    pub symbol_id: u32,
    /// Positive power-of-ten price scale used for integer ticks.
    pub price_scale: i64,
    /// Positive power-of-ten quantity scale used for integer lots.
    pub quantity_scale: i64,
    /// Total normalized events included in the session.
    pub event_count: u64,
    /// Earliest `available_at_ns` observed in the session (`0` when empty).
    pub first_available_ns: u64,
    /// Latest `available_at_ns` observed in the session (`0` when empty).
    pub last_available_ns: u64,
    /// Number of archived [`NormalizedEvent::Gap`] markers present in the session.
    pub gap_count: u64,
    /// Events rejected due to bounded queue saturation.
    pub dropped_events: u64,
    /// True when recording saturated or was explicitly marked incomplete.
    pub incomplete: bool,
    /// True only when `!incomplete && dropped_events == 0 && gap_count == 0`.
    pub replay_certified: bool,
    /// FNV-1a integrity hash over the canonical encoded event payload bytes.
    pub payload_hash: u64,
}

impl EventSessionManifest {
    /// Builds a manifest directly from an ordered slice of normalized events.
    #[must_use]
    pub fn from_events(
        provider: Provider,
        symbol_id: u32,
        price_scale: i64,
        quantity_scale: i64,
        dropped_events: u64,
        incomplete: bool,
        events: &[NormalizedEvent],
    ) -> Self {
        let mut payload = Vec::with_capacity(events.len().saturating_mul(64));
        let mut first_ns = u64::MAX;
        let mut last_ns = 0_u64;
        let mut gap_count = 0_u64;
        for event in events {
            let ts = event.available_at_ns();
            first_ns = first_ns.min(ts);
            last_ns = last_ns.max(ts);
            if matches!(event, NormalizedEvent::Gap(_)) {
                gap_count = gap_count.saturating_add(1);
            }
            let _ = encode_event(event, &mut payload);
        }
        let payload_hash = content_hash(&payload);
        let first_available_ns = if events.is_empty() { 0 } else { first_ns };
        Self {
            version: EVENT_JOURNAL_VERSION,
            provider,
            symbol_id,
            price_scale,
            quantity_scale,
            event_count: events.len() as u64,
            first_available_ns,
            last_available_ns: last_ns,
            gap_count,
            dropped_events,
            incomplete,
            replay_certified: !incomplete && dropped_events == 0 && gap_count == 0,
            payload_hash,
        }
    }
}

/// Verified session returned by [`import_event_bundle`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ImportedEventSession {
    /// Verified provenance manifest.
    pub manifest: EventSessionManifest,
    /// Decoded normalized events in bundle order.
    pub events: Vec<NormalizedEvent>,
}

/// Result of attempting to enqueue one event into [`EventRecorder`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RecordOutcome {
    /// Event was accepted into the hot queue.
    Recorded {
        /// Current queued payload size in bytes.
        queued_bytes: usize,
    },
    /// Queue budget was saturated; event was dropped and certification withheld.
    Overloaded {
        /// Cumulative dropped events for this recorder.
        dropped_events: u64,
    },
}

/// Summary returned when [`EventRecorder::flush_segment`] persists a batch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RecordedSegmentInfo {
    /// Immutable segment key persisted in [`SegmentStore`].
    pub key: SegmentKey,
    /// Number of events encoded in this segment.
    pub event_count: u64,
    /// Total encoded bytes written to disk.
    pub bytes: u64,
    /// Number of older segments evicted to stay within disk budget.
    pub evicted_count: usize,
}

/// Snapshot of recorder queue, retention, loss, and certification counters.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RecorderStats {
    /// Bytes currently held in the hot in-memory queue.
    pub queued_bytes: usize,
    /// Total bytes retained on disk under the rolling cache budget.
    pub retained_disk_bytes: u64,
    /// Total events accepted across the lifetime of the recorder.
    pub recorded_events: u64,
    /// Total events dropped due to queue saturation.
    pub dropped_events: u64,
    /// Total gap markers recorded.
    pub gap_count: u64,
    /// Total segments flushed to disk.
    pub flushed_segments: u64,
    /// True once any overload occurred.
    pub incomplete: bool,
    /// True only when no drops, no overload, and no gaps occurred.
    pub replay_certified: bool,
}

/// Bounded local event recorder backed by immutable [`SegmentStore`] files and LRU retention.
pub struct EventRecorder {
    store: SegmentStore,
    cache: CacheIndex,
    symbol_id: u32,
    interval_ns: u64,
    provider: Provider,
    price_scale: i64,
    quantity_scale: i64,
    max_queue_bytes: usize,
    queue_buf: Vec<u8>,
    queue_event_count: u64,
    queue_first_ns: Option<u64>,
    last_segment_start_ns: Option<u64>,
    last_status: DataStatus,
    recorded_events: u64,
    dropped_events: u64,
    gap_count: u64,
    flushed_segments: u64,
    incomplete: bool,
    access_tick: u64,
}

impl EventRecorder {
    /// Creates a new bounded recorder writing immutable segments to `store`.
    #[allow(clippy::too_many_arguments)]
    #[must_use]
    pub fn new(
        store: SegmentStore,
        symbol_id: u32,
        interval_ns: u64,
        provider: Provider,
        price_scale: i64,
        quantity_scale: i64,
        max_queue_bytes: usize,
        disk_budget_bytes: u64,
    ) -> Self {
        Self {
            store,
            cache: CacheIndex::new(CacheBudget::new(disk_budget_bytes.max(1))),
            symbol_id,
            interval_ns: interval_ns.max(1),
            provider,
            price_scale,
            quantity_scale,
            max_queue_bytes: max_queue_bytes.max(1),
            queue_buf: Vec::new(),
            queue_event_count: 0,
            queue_first_ns: None,
            last_segment_start_ns: None,
            last_status: DataStatus::Live,
            recorded_events: 0,
            dropped_events: 0,
            gap_count: 0,
            flushed_segments: 0,
            incomplete: false,
            access_tick: 0,
        }
    }

    /// Attempts to append one normalized event without silently overflowing the queue.
    pub fn record(&mut self, event: NormalizedEvent) -> RecordOutcome {
        let mut encoded = Vec::with_capacity(64);
        if encode_event(&event, &mut encoded).is_err() {
            self.dropped_events = self.dropped_events.saturating_add(1);
            self.incomplete = true;
            return RecordOutcome::Overloaded {
                dropped_events: self.dropped_events,
            };
        }
        if self.queue_buf.len().saturating_add(encoded.len()) > self.max_queue_bytes {
            self.dropped_events = self.dropped_events.saturating_add(1);
            self.incomplete = true;
            return RecordOutcome::Overloaded {
                dropped_events: self.dropped_events,
            };
        }
        if self.queue_first_ns.is_none() {
            self.queue_first_ns = Some(event.available_at_ns());
        }
        if matches!(event, NormalizedEvent::Gap(_)) {
            self.gap_count = self.gap_count.saturating_add(1);
            self.last_status = DataStatus::Gap;
        }
        self.queue_buf.extend_from_slice(&encoded);
        self.queue_event_count = self.queue_event_count.saturating_add(1);
        self.recorded_events = self.recorded_events.saturating_add(1);
        RecordOutcome::Recorded {
            queued_bytes: self.queue_buf.len(),
        }
    }

    /// Persists the queued events as one immutable segment and enforces rolling LRU retention.
    pub fn flush_segment(&mut self) -> Result<Option<RecordedSegmentInfo>, JournalError> {
        if self.queue_event_count == 0 {
            return Ok(None);
        }
        let mut start_ns = self.queue_first_ns.unwrap_or(0);
        if let Some(prev) = self.last_segment_start_ns {
            if start_ns <= prev {
                start_ns = prev.saturating_add(1);
            }
        }
        let key = SegmentKey {
            symbol_id: self.symbol_id,
            interval_ns: self.interval_ns,
            start_ns,
        };

        let mut segment = Vec::with_capacity(14 + self.queue_buf.len());
        segment.extend_from_slice(EVENT_JOURNAL_MAGIC);
        segment.extend_from_slice(&EVENT_JOURNAL_VERSION.to_le_bytes());
        segment.extend_from_slice(&self.queue_event_count.to_le_bytes());
        segment.extend_from_slice(&self.queue_buf);

        self.access_tick = self.access_tick.saturating_add(1);
        let status = if self.incomplete {
            DataStatus::Gap
        } else {
            self.last_status
        };
        let metadata = self.store.write(key, &segment, self.access_tick, status)?;
        let mutation = self.cache.upsert(metadata);
        let evicted_count = mutation.evicted.len();
        for evicted in mutation.evicted {
            let _ = self.store.delete(evicted.key);
        }

        let event_count = self.queue_event_count;
        self.queue_buf.clear();
        self.queue_event_count = 0;
        self.queue_first_ns = None;
        self.last_segment_start_ns = Some(start_ns);
        self.last_status = DataStatus::Live;
        self.flushed_segments = self.flushed_segments.saturating_add(1);

        Ok(Some(RecordedSegmentInfo {
            key,
            event_count,
            bytes: metadata.bytes,
            evicted_count,
        }))
    }

    /// Returns recorder counters and honest certification status.
    #[must_use]
    pub fn stats(&self) -> RecorderStats {
        RecorderStats {
            queued_bytes: self.queue_buf.len(),
            retained_disk_bytes: self.cache.retained_bytes(),
            recorded_events: self.recorded_events,
            dropped_events: self.dropped_events,
            gap_count: self.gap_count,
            flushed_segments: self.flushed_segments,
            incomplete: self.incomplete,
            replay_certified: !self.incomplete && self.dropped_events == 0 && self.gap_count == 0,
        }
    }

    /// Returns the recorder's configured provider and unit scales.
    #[must_use]
    pub fn metadata(&self) -> (Provider, u32, i64, i64) {
        (self.provider, self.symbol_id, self.price_scale, self.quantity_scale)
    }
}

/// Decodes all events from a flushed raw immutable segment payload.
pub fn decode_segment(bytes: &[u8]) -> Result<Vec<NormalizedEvent>, JournalError> {
    let mut cursor = Cursor::new(bytes);
    let magic = cursor.read_exact(4)?;
    if magic != EVENT_JOURNAL_MAGIC {
        return Err(JournalError::InvalidMagic);
    }
    let version = cursor.read_u16()?;
    if version != EVENT_JOURNAL_VERSION {
        return Err(JournalError::UnsupportedVersion(version));
    }
    let count = cursor.read_u64()? as usize;
    if count > MAX_EVENTS_PER_BUNDLE {
        return Err(JournalError::LimitExceeded);
    }
    let mut events = Vec::with_capacity(count.min(1024));
    for _ in 0..count {
        let (event, consumed) = decode_event(cursor.remaining())?;
        cursor.advance(consumed)?;
        events.push(event);
    }
    if !cursor.remaining().is_empty() {
        return Err(JournalError::CorruptBundle);
    }
    Ok(events)
}

/// Encodes one [`NormalizedEvent`] into canonical little-endian binary bytes.
pub fn encode_event(event: &NormalizedEvent, out: &mut Vec<u8>) -> Result<(), JournalError> {
    match event {
        NormalizedEvent::Trade(t) => {
            out.push(1);
            encode_header(&t.header, out);
            out.extend_from_slice(&t.symbol_id.to_le_bytes());
            out.extend_from_slice(&t.timestamp_ns.to_le_bytes());
            out.extend_from_slice(&t.price_ticks.to_le_bytes());
            out.extend_from_slice(&t.quantity.to_le_bytes());
            out.push(match t.aggressor_side {
                AggressorSide::Buy => 1,
                AggressorSide::Sell => 2,
                AggressorSide::Unknown => 0,
            });
        }
        NormalizedEvent::DepthSnapshot(s) => {
            if s.bids.len() > MAX_LEVELS_PER_EVENT || s.asks.len() > MAX_LEVELS_PER_EVENT {
                return Err(JournalError::LimitExceeded);
            }
            out.push(2);
            encode_header(&s.header, out);
            out.extend_from_slice(&s.symbol_id.to_le_bytes());
            out.extend_from_slice(&s.timestamp_ns.to_le_bytes());
            out.extend_from_slice(&s.available_at_ns.to_le_bytes());
            out.extend_from_slice(&s.connection_epoch.to_le_bytes());
            out.extend_from_slice(&s.last_update_id.to_le_bytes());
            encode_opt_i32(s.checksum, out);
            encode_levels(&s.bids, out);
            encode_levels(&s.asks, out);
        }
        NormalizedEvent::DepthDelta(d) => {
            if d.bids.len() > MAX_LEVELS_PER_EVENT || d.asks.len() > MAX_LEVELS_PER_EVENT {
                return Err(JournalError::LimitExceeded);
            }
            out.push(3);
            encode_header(&d.header, out);
            out.extend_from_slice(&d.symbol_id.to_le_bytes());
            out.extend_from_slice(&d.timestamp_ns.to_le_bytes());
            out.extend_from_slice(&d.available_at_ns.to_le_bytes());
            out.extend_from_slice(&d.connection_epoch.to_le_bytes());
            out.extend_from_slice(&d.first_update_id.to_le_bytes());
            out.extend_from_slice(&d.final_update_id.to_le_bytes());
            encode_opt_u64(d.previous_update_id, out);
            encode_opt_i32(d.checksum, out);
            encode_levels(&d.bids, out);
            encode_levels(&d.asks, out);
        }
        NormalizedEvent::Gap(g) => {
            out.push(4);
            encode_header(&g.header, out);
            out.extend_from_slice(&g.symbol_id.to_le_bytes());
            out.extend_from_slice(&g.timestamp_ns.to_le_bytes());
            out.extend_from_slice(&g.available_at_ns.to_le_bytes());
            out.extend_from_slice(&g.connection_epoch.to_le_bytes());
            out.extend_from_slice(&g.expected_sequence.to_le_bytes());
            out.extend_from_slice(&g.observed_sequence.to_le_bytes());
            out.push(encode_gap_reason(g.reason));
        }
    }
    Ok(())
}

/// Decodes one [`NormalizedEvent`] from canonical bytes, returning `(event, bytes_consumed)`.
pub fn decode_event(bytes: &[u8]) -> Result<(NormalizedEvent, usize), JournalError> {
    let mut cursor = Cursor::new(bytes);
    let kind = cursor.read_u8()?;
    let event = match kind {
        1 => {
            let header = decode_header(&mut cursor)?;
            let symbol_id = cursor.read_u32()?;
            let timestamp_ns = cursor.read_u64()?;
            let price_ticks = cursor.read_i64()?;
            let quantity = cursor.read_i64()?;
            let aggressor_side = match cursor.read_u8()? {
                0 => AggressorSide::Unknown,
                1 => AggressorSide::Buy,
                2 => AggressorSide::Sell,
                _ => return Err(JournalError::InvalidTag),
            };
            NormalizedEvent::Trade(TradeEvent {
                header,
                symbol_id,
                timestamp_ns,
                price_ticks,
                quantity,
                aggressor_side,
            })
        }
        2 => {
            let header = decode_header(&mut cursor)?;
            let symbol_id = cursor.read_u32()?;
            let timestamp_ns = cursor.read_u64()?;
            let available_at_ns = cursor.read_u64()?;
            let connection_epoch = cursor.read_u32()?;
            let last_update_id = cursor.read_u64()?;
            let checksum = decode_opt_i32(&mut cursor)?;
            let bids = decode_levels(&mut cursor)?;
            let asks = decode_levels(&mut cursor)?;
            NormalizedEvent::DepthSnapshot(DepthSnapshotEvent {
                header,
                symbol_id,
                timestamp_ns,
                available_at_ns,
                connection_epoch,
                last_update_id,
                checksum,
                bids,
                asks,
            })
        }
        3 => {
            let header = decode_header(&mut cursor)?;
            let symbol_id = cursor.read_u32()?;
            let timestamp_ns = cursor.read_u64()?;
            let available_at_ns = cursor.read_u64()?;
            let connection_epoch = cursor.read_u32()?;
            let first_update_id = cursor.read_u64()?;
            let final_update_id = cursor.read_u64()?;
            let previous_update_id = decode_opt_u64(&mut cursor)?;
            let checksum = decode_opt_i32(&mut cursor)?;
            let bids = decode_levels(&mut cursor)?;
            let asks = decode_levels(&mut cursor)?;
            NormalizedEvent::DepthDelta(DepthDeltaEvent {
                header,
                symbol_id,
                timestamp_ns,
                available_at_ns,
                connection_epoch,
                first_update_id,
                final_update_id,
                previous_update_id,
                checksum,
                bids,
                asks,
            })
        }
        4 => {
            let header = decode_header(&mut cursor)?;
            let symbol_id = cursor.read_u32()?;
            let timestamp_ns = cursor.read_u64()?;
            let available_at_ns = cursor.read_u64()?;
            let connection_epoch = cursor.read_u32()?;
            let expected_sequence = cursor.read_u64()?;
            let observed_sequence = cursor.read_u64()?;
            let reason = decode_gap_reason(cursor.read_u8()?)?;
            NormalizedEvent::Gap(GapEvent {
                header,
                symbol_id,
                timestamp_ns,
                available_at_ns,
                connection_epoch,
                expected_sequence,
                observed_sequence,
                reason,
            })
        }
        _ => return Err(JournalError::InvalidTag),
    };
    Ok((event, cursor.pos))
}

/// Exports a portable immutable binary bundle with manifest and trailing integrity hash.
pub fn export_event_bundle(
    manifest: &EventSessionManifest,
    events: &[NormalizedEvent],
) -> Result<Vec<u8>, JournalError> {
    if events.len() > MAX_EVENTS_PER_BUNDLE || manifest.event_count != events.len() as u64 {
        return Err(JournalError::CorruptBundle);
    }
    let mut payload = Vec::with_capacity(events.len().saturating_mul(64));
    for event in events {
        encode_event(event, &mut payload)?;
    }
    let payload_hash = content_hash(&payload);
    if payload_hash != manifest.payload_hash {
        return Err(JournalError::CorruptBundle);
    }

    let mut out = Vec::with_capacity(96 + payload.len());
    out.extend_from_slice(EVENT_JOURNAL_MAGIC);
    out.extend_from_slice(&EVENT_JOURNAL_VERSION.to_le_bytes());
    out.push(encode_provider(manifest.provider));
    out.extend_from_slice(&manifest.symbol_id.to_le_bytes());
    out.extend_from_slice(&manifest.price_scale.to_le_bytes());
    out.extend_from_slice(&manifest.quantity_scale.to_le_bytes());
    out.extend_from_slice(&manifest.event_count.to_le_bytes());
    out.extend_from_slice(&manifest.first_available_ns.to_le_bytes());
    out.extend_from_slice(&manifest.last_available_ns.to_le_bytes());
    out.extend_from_slice(&manifest.gap_count.to_le_bytes());
    out.extend_from_slice(&manifest.dropped_events.to_le_bytes());
    out.push(u8::from(manifest.incomplete));
    out.push(u8::from(manifest.replay_certified));
    out.extend_from_slice(&manifest.payload_hash.to_le_bytes());
    out.extend_from_slice(&(payload.len() as u64).to_le_bytes());
    out.extend_from_slice(&payload);
    let bundle_hash = content_hash(&out);
    out.extend_from_slice(&bundle_hash.to_le_bytes());
    Ok(out)
}

/// Imports and verifies a portable event bundle, rejecting any tampering or corruption.
pub fn import_event_bundle(bytes: &[u8]) -> Result<ImportedEventSession, JournalError> {
    if bytes.len() < 8 {
        return Err(JournalError::UnexpectedEof);
    }
    let split = bytes.len() - 8;
    let body = &bytes[..split];
    let expected_bundle_hash = u64::from_le_bytes(
        bytes[split..]
            .try_into()
            .map_err(|_| JournalError::UnexpectedEof)?,
    );
    if content_hash(body) != expected_bundle_hash {
        return Err(JournalError::CorruptBundle);
    }

    let mut cursor = Cursor::new(body);
    let magic = cursor.read_exact(4)?;
    if magic != EVENT_JOURNAL_MAGIC {
        return Err(JournalError::InvalidMagic);
    }
    let version = cursor.read_u16()?;
    if version != EVENT_JOURNAL_VERSION {
        return Err(JournalError::UnsupportedVersion(version));
    }
    let provider = decode_provider(cursor.read_u8()?)?;
    let symbol_id = cursor.read_u32()?;
    let price_scale = cursor.read_i64()?;
    let quantity_scale = cursor.read_i64()?;
    let event_count = cursor.read_u64()?;
    if event_count as usize > MAX_EVENTS_PER_BUNDLE {
        return Err(JournalError::LimitExceeded);
    }
    let first_available_ns = cursor.read_u64()?;
    let last_available_ns = cursor.read_u64()?;
    let gap_count = cursor.read_u64()?;
    let dropped_events = cursor.read_u64()?;
    let incomplete = decode_bool(cursor.read_u8()?)?;
    let replay_certified = decode_bool(cursor.read_u8()?)?;
    let payload_hash = cursor.read_u64()?;
    let payload_len = cursor.read_u64()? as usize;
    let payload = cursor.read_exact(payload_len)?;
    if !cursor.remaining().is_empty() {
        return Err(JournalError::CorruptBundle);
    }
    if content_hash(payload) != payload_hash {
        return Err(JournalError::CorruptBundle);
    }

    let mut pcursor = Cursor::new(payload);
    let mut events = Vec::with_capacity((event_count as usize).min(4_096));
    let mut observed_gaps = 0_u64;
    for _ in 0..event_count {
        let (event, consumed) = decode_event(pcursor.remaining())?;
        pcursor.advance(consumed)?;
        if matches!(event, NormalizedEvent::Gap(_)) {
            observed_gaps = observed_gaps.saturating_add(1);
        }
        events.push(event);
    }
    if !pcursor.remaining().is_empty() || observed_gaps != gap_count {
        return Err(JournalError::CorruptBundle);
    }

    Ok(ImportedEventSession {
        manifest: EventSessionManifest {
            version,
            provider,
            symbol_id,
            price_scale,
            quantity_scale,
            event_count,
            first_available_ns,
            last_available_ns,
            gap_count,
            dropped_events,
            incomplete,
            replay_certified,
            payload_hash,
        },
        events,
    })
}

fn encode_header(header: &EventHeader, out: &mut Vec<u8>) {
    out.extend_from_slice(&header.protocol_version.to_le_bytes());
    out.extend_from_slice(&header.stream_id.to_le_bytes());
    out.extend_from_slice(&header.sequence.to_le_bytes());
    out.extend_from_slice(&header.received_at_ns.to_le_bytes());
    out.push(encode_provider(header.provider));
    out.push(match header.environment {
        Environment::Simulation => 0,
        Environment::Paper => 1,
        Environment::Live => 2,
    });
    out.push(match header.data_status {
        DataStatus::Live => 0,
        DataStatus::Stale => 1,
        DataStatus::Gap => 2,
        DataStatus::Unavailable => 3,
    });
}

fn decode_header(cursor: &mut Cursor<'_>) -> Result<EventHeader, JournalError> {
    let protocol_version = cursor.read_u16()?;
    let stream_id = cursor.read_u32()?;
    let sequence = cursor.read_u64()?;
    let received_at_ns = cursor.read_u64()?;
    let provider = decode_provider(cursor.read_u8()?)?;
    let environment = match cursor.read_u8()? {
        0 => Environment::Simulation,
        1 => Environment::Paper,
        2 => Environment::Live,
        _ => return Err(JournalError::InvalidTag),
    };
    let data_status = match cursor.read_u8()? {
        0 => DataStatus::Live,
        1 => DataStatus::Stale,
        2 => DataStatus::Gap,
        3 => DataStatus::Unavailable,
        _ => return Err(JournalError::InvalidTag),
    };
    Ok(EventHeader {
        protocol_version,
        stream_id,
        sequence,
        received_at_ns,
        provider,
        environment,
        data_status,
    })
}

fn encode_levels(levels: &[PriceLevel], out: &mut Vec<u8>) {
    out.extend_from_slice(&(levels.len() as u32).to_le_bytes());
    for level in levels {
        out.extend_from_slice(&level.price_ticks.to_le_bytes());
        out.extend_from_slice(&level.quantity.to_le_bytes());
    }
}

fn decode_levels(cursor: &mut Cursor<'_>) -> Result<Vec<PriceLevel>, JournalError> {
    let count = cursor.read_u32()? as usize;
    if count > MAX_LEVELS_PER_EVENT {
        return Err(JournalError::LimitExceeded);
    }
    let mut levels = Vec::with_capacity(count);
    for _ in 0..count {
        levels.push(PriceLevel {
            price_ticks: cursor.read_i64()?,
            quantity: cursor.read_i64()?,
        });
    }
    Ok(levels)
}

fn encode_opt_i32(value: Option<i32>, out: &mut Vec<u8>) {
    match value {
        Some(v) => {
            out.push(1);
            out.extend_from_slice(&v.to_le_bytes());
        }
        None => out.push(0),
    }
}

fn decode_opt_i32(cursor: &mut Cursor<'_>) -> Result<Option<i32>, JournalError> {
    match cursor.read_u8()? {
        0 => Ok(None),
        1 => Ok(Some(cursor.read_i32()?)),
        _ => Err(JournalError::InvalidTag),
    }
}

fn encode_opt_u64(value: Option<u64>, out: &mut Vec<u8>) {
    match value {
        Some(v) => {
            out.push(1);
            out.extend_from_slice(&v.to_le_bytes());
        }
        None => out.push(0),
    }
}

fn decode_opt_u64(cursor: &mut Cursor<'_>) -> Result<Option<u64>, JournalError> {
    match cursor.read_u8()? {
        0 => Ok(None),
        1 => Ok(Some(cursor.read_u64()?)),
        _ => Err(JournalError::InvalidTag),
    }
}

fn encode_provider(provider: Provider) -> u8 {
    match provider {
        Provider::Binance => 0,
        Provider::GateIo => 1,
        Provider::Bybit => 2,
        Provider::Okx => 3,
        Provider::Fixture => 4,
    }
}

fn decode_provider(tag: u8) -> Result<Provider, JournalError> {
    match tag {
        0 => Ok(Provider::Binance),
        1 => Ok(Provider::GateIo),
        2 => Ok(Provider::Bybit),
        3 => Ok(Provider::Okx),
        4 => Ok(Provider::Fixture),
        _ => Err(JournalError::InvalidTag),
    }
}

fn encode_gap_reason(reason: GapReason) -> u8 {
    match reason {
        GapReason::SequenceGap => 1,
        GapReason::ChecksumMismatch => 2,
        GapReason::CrossedBook => 3,
        GapReason::SnapshotRequired => 4,
        GapReason::RecorderOverload => 5,
    }
}

fn decode_gap_reason(tag: u8) -> Result<GapReason, JournalError> {
    match tag {
        1 => Ok(GapReason::SequenceGap),
        2 => Ok(GapReason::ChecksumMismatch),
        3 => Ok(GapReason::CrossedBook),
        4 => Ok(GapReason::SnapshotRequired),
        5 => Ok(GapReason::RecorderOverload),
        _ => Err(JournalError::InvalidTag),
    }
}

fn decode_bool(tag: u8) -> Result<bool, JournalError> {
    match tag {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(JournalError::InvalidTag),
    }
}

struct Cursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn remaining(&self) -> &'a [u8] {
        &self.bytes[self.pos..]
    }

    fn advance(&mut self, count: usize) -> Result<(), JournalError> {
        let next = self.pos.checked_add(count).ok_or(JournalError::UnexpectedEof)?;
        if next > self.bytes.len() {
            return Err(JournalError::UnexpectedEof);
        }
        self.pos = next;
        Ok(())
    }

    fn read_exact(&mut self, count: usize) -> Result<&'a [u8], JournalError> {
        let end = self.pos.checked_add(count).ok_or(JournalError::UnexpectedEof)?;
        if end > self.bytes.len() {
            return Err(JournalError::UnexpectedEof);
        }
        let slice = &self.bytes[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_u8(&mut self) -> Result<u8, JournalError> {
        Ok(self.read_exact(1)?[0])
    }

    fn read_u16(&mut self) -> Result<u16, JournalError> {
        Ok(u16::from_le_bytes(
            self.read_exact(2)?
                .try_into()
                .map_err(|_| JournalError::UnexpectedEof)?,
        ))
    }

    fn read_u32(&mut self) -> Result<u32, JournalError> {
        Ok(u32::from_le_bytes(
            self.read_exact(4)?
                .try_into()
                .map_err(|_| JournalError::UnexpectedEof)?,
        ))
    }

    fn read_i32(&mut self) -> Result<i32, JournalError> {
        Ok(i32::from_le_bytes(
            self.read_exact(4)?
                .try_into()
                .map_err(|_| JournalError::UnexpectedEof)?,
        ))
    }

    fn read_u64(&mut self) -> Result<u64, JournalError> {
        Ok(u64::from_le_bytes(
            self.read_exact(8)?
                .try_into()
                .map_err(|_| JournalError::UnexpectedEof)?,
        ))
    }

    fn read_i64(&mut self) -> Result<i64, JournalError> {
        Ok(i64::from_le_bytes(
            self.read_exact(8)?
                .try_into()
                .map_err(|_| JournalError::UnexpectedEof)?,
        ))
    }
}

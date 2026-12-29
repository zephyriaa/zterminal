//! Versioned internal contracts for ZTerminal desktop data transport.
//!
//! These types deliberately carry provider, environment, status, and sequence
//! metadata. A renderer or analytics engine must not manufacture data that was
//! absent from an upstream feed.

/// The first supported binary/control envelope version.
pub const PROTOCOL_VERSION: u16 = 1;

/// Identifies the origin that supplied a normalized event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Provider {
    /// Binance public market data.
    Binance,
    /// Gate.io public market data.
    GateIo,
    /// Bybit linear perpetual public market data.
    Bybit,
    /// OKX linear swap public market data.
    Okx,
    /// A provider used only for deterministic development fixtures.
    Fixture,
}

/// Declares whether a normalized event is simulated, paper, or live.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Environment {
    /// Deterministic fixture or test data.
    Simulation,
    /// A paper-trading environment.
    Paper,
    /// A provider-labelled live environment.
    Live,
}

/// Describes whether data is currently usable for analysis.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DataStatus {
    /// The feed is verified for the event's declared provider and environment.
    Live,
    /// The latest state is older than the declared freshness budget.
    Stale,
    /// A sequence gap or malformed input makes the relevant range unavailable.
    Gap,
    /// The provider has not supplied the requested input.
    Unavailable,
}

/// Transport metadata attached to every normalized event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct EventHeader {
    /// Contract version understood by the receiver.
    pub protocol_version: u16,
    /// Logical subscription stream identifier.
    pub stream_id: u32,
    /// Strictly monotonic sequence number within a stream.
    pub sequence: u64,
    /// UTC receive time expressed as nanoseconds since Unix epoch.
    pub received_at_ns: u64,
    /// Provider provenance.
    pub provider: Provider,
    /// Declared provider environment.
    pub environment: Environment,
    /// Freshness/integrity state at normalization time.
    pub data_status: DataStatus,
}

impl EventHeader {
    /// Creates a header for an explicitly declared input event.
    pub const fn new(
        stream_id: u32,
        sequence: u64,
        received_at_ns: u64,
        provider: Provider,
        environment: Environment,
        data_status: DataStatus,
    ) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION,
            stream_id,
            sequence,
            received_at_ns,
            provider,
            environment,
            data_status,
        }
    }
}

/// The observed aggressor classification when a provider supplies it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AggressorSide {
    /// Buyer-initiated trade reported by the provider.
    Buy,
    /// Seller-initiated trade reported by the provider.
    Sell,
    /// The provider did not supply an inspectable classification.
    Unknown,
}

/// Compact normalized trade event using integer tick and quantity units.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TradeEvent {
    /// Envelope metadata.
    pub header: EventHeader,
    /// Dictionary-backed symbol identifier, never a repeated symbol string.
    pub symbol_id: u32,
    /// Exchange event time in UTC nanoseconds.
    pub timestamp_ns: u64,
    /// Price expressed in the contract's integer tick scale.
    pub price_ticks: i64,
    /// Positive quantity expressed in the contract's quantity scale.
    pub quantity: i64,
    /// Provider-supplied aggressor side, when available.
    pub aggressor_side: AggressorSide,
}

/// Compact normalized OHLCV bar produced from verified local inputs.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Bar {
    /// Symbol dictionary identifier.
    pub symbol_id: u32,
    /// Inclusive UTC start in nanoseconds.
    pub open_time_ns: u64,
    /// Bar duration in nanoseconds.
    pub interval_ns: u64,
    /// Open in integer ticks.
    pub open_ticks: i64,
    /// High in integer ticks.
    pub high_ticks: i64,
    /// Low in integer ticks.
    pub low_ticks: i64,
    /// Close in integer ticks.
    pub close_ticks: i64,
    /// Total positive quantity for the interval.
    pub volume: i64,
    /// The last verified sequence contributing to the bar.
    pub last_sequence: u64,
    /// Integrity state propagated from contributing input.
    pub data_status: DataStatus,
}

/// The only supported reason to discard an event from a local pipeline.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ValidationError {
    /// The sender and receiver do not support a common protocol version.
    UnsupportedProtocolVersion,
    /// Quantity is zero or negative.
    NonPositiveQuantity,
    /// Price is not representable in the declared tick unit.
    InvalidPrice,
}

/// Normalized price-level entry using integer ticks and quantity units.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PriceLevel {
    /// Price expressed in the contract's integer tick scale.
    pub price_ticks: i64,
    /// Non-negative resting quantity in the contract's quantity scale (`0` deletes level).
    pub quantity: i64,
}

/// Identifies the logical market-data channel carried by a normalized event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChannelKind {
    /// Executed trade print stream.
    Trades,
    /// Full Level 2 order-book snapshot.
    DepthSnapshot,
    /// Incremental Level 2 order-book delta.
    DepthDelta,
    /// Explicit discontinuity or overload marker archived into the stream.
    GapMarker,
}

/// Classifies why continuity was lost or a book/recorder reset occurred.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GapReason {
    /// One or more upstream sequence IDs were skipped.
    SequenceGap,
    /// Venue checksum verification disagreed with the reconstructed book.
    ChecksumMismatch,
    /// Best bid reached or exceeded best ask.
    CrossedBook,
    /// Incremental updates arrived before a valid snapshot bridged continuity.
    SnapshotRequired,
    /// Bounded hot queue or delta buffer saturated and dropped updates.
    RecorderOverload,
}

/// Normalized Level 2 order-book snapshot event.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepthSnapshotEvent {
    /// Envelope metadata.
    pub header: EventHeader,
    /// Dictionary-backed symbol identifier.
    pub symbol_id: u32,
    /// Exchange event time in UTC nanoseconds.
    pub timestamp_ns: u64,
    /// Local availability time used for leak-free deterministic replay.
    pub available_at_ns: u64,
    /// Monotonic connection epoch incremented across reconnects/resets.
    pub connection_epoch: u32,
    /// Venue sequence/update identifier covered by this snapshot.
    pub last_update_id: u64,
    /// Optional venue checksum (for example, OKX signed CRC32).
    pub checksum: Option<i32>,
    /// Resting bid levels in integer units.
    pub bids: Vec<PriceLevel>,
    /// Resting ask levels in integer units.
    pub asks: Vec<PriceLevel>,
}

/// Normalized incremental Level 2 order-book delta event.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepthDeltaEvent {
    /// Envelope metadata.
    pub header: EventHeader,
    /// Dictionary-backed symbol identifier.
    pub symbol_id: u32,
    /// Exchange event time in UTC nanoseconds.
    pub timestamp_ns: u64,
    /// Local availability time used for leak-free deterministic replay.
    pub available_at_ns: u64,
    /// Monotonic connection epoch incremented across reconnects/resets.
    pub connection_epoch: u32,
    /// First update ID included in this delta batch.
    pub first_update_id: u64,
    /// Final update ID included in this delta batch.
    pub final_update_id: u64,
    /// Prior update ID required for strict continuity (Binance futures `pu` / OKX `prevSeqId`).
    pub previous_update_id: Option<u64>,
    /// Optional venue checksum (for example, OKX signed CRC32).
    pub checksum: Option<i32>,
    /// Changed bid levels (`quantity == 0` deletes the level).
    pub bids: Vec<PriceLevel>,
    /// Changed ask levels (`quantity == 0` deletes the level).
    pub asks: Vec<PriceLevel>,
}

/// Explicit discontinuity event archived alongside normalized market data.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GapEvent {
    /// Envelope metadata (`data_status` should be `DataStatus::Gap`).
    pub header: EventHeader,
    /// Dictionary-backed symbol identifier.
    pub symbol_id: u32,
    /// Exchange/source timestamp in UTC nanoseconds when detected.
    pub timestamp_ns: u64,
    /// Local availability time used for deterministic replay ordering.
    pub available_at_ns: u64,
    /// Connection epoch active when the discontinuity occurred.
    pub connection_epoch: u32,
    /// Next sequence identifier expected before the discontinuity.
    pub expected_sequence: u64,
    /// Sequence identifier actually observed after the discontinuity.
    pub observed_sequence: u64,
    /// Cause of the archived discontinuity.
    pub reason: GapReason,
}

/// Unified normalized event stream envelope consumed by recorder and replay cursor.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NormalizedEvent {
    /// Executed trade event.
    Trade(TradeEvent),
    /// Full Level 2 order-book snapshot event.
    DepthSnapshot(DepthSnapshotEvent),
    /// Incremental Level 2 order-book delta event.
    DepthDelta(DepthDeltaEvent),
    /// Explicit discontinuity or overload marker.
    Gap(GapEvent),
}

impl NormalizedEvent {
    /// Returns the transport envelope header for this event.
    #[must_use]
    pub fn header(&self) -> &EventHeader {
        match self {
            Self::Trade(event) => &event.header,
            Self::DepthSnapshot(event) => &event.header,
            Self::DepthDelta(event) => &event.header,
            Self::Gap(event) => &event.header,
        }
    }

    /// Returns the timestamp when the event became locally usable for replay.
    #[must_use]
    pub fn available_at_ns(&self) -> u64 {
        match self {
            Self::Trade(event) => event.header.received_at_ns.max(event.timestamp_ns),
            Self::DepthSnapshot(event) => event.available_at_ns,
            Self::DepthDelta(event) => event.available_at_ns,
            Self::Gap(event) => event.available_at_ns,
        }
    }

    /// Returns the source/exchange event timestamp in UTC nanoseconds.
    #[must_use]
    pub fn timestamp_ns(&self) -> u64 {
        match self {
            Self::Trade(event) => event.timestamp_ns,
            Self::DepthSnapshot(event) => event.timestamp_ns,
            Self::DepthDelta(event) => event.timestamp_ns,
            Self::Gap(event) => event.timestamp_ns,
        }
    }

    /// Returns the dictionary-backed symbol identifier.
    #[must_use]
    pub fn symbol_id(&self) -> u32 {
        match self {
            Self::Trade(event) => event.symbol_id,
            Self::DepthSnapshot(event) => event.symbol_id,
            Self::DepthDelta(event) => event.symbol_id,
            Self::Gap(event) => event.symbol_id,
        }
    }

    /// Returns the logical channel classification for this event.
    #[must_use]
    pub fn channel(&self) -> ChannelKind {
        match self {
            Self::Trade(_) => ChannelKind::Trades,
            Self::DepthSnapshot(_) => ChannelKind::DepthSnapshot,
            Self::DepthDelta(_) => ChannelKind::DepthDelta,
            Self::Gap(_) => ChannelKind::GapMarker,
        }
    }
}

/// Validates event-local invariants; sequence validation is stream stateful and
/// lives in `zt-core`.
pub fn validate_trade(event: &TradeEvent) -> Result<(), ValidationError> {
    if event.header.protocol_version != PROTOCOL_VERSION {
        return Err(ValidationError::UnsupportedProtocolVersion);
    }
    if event.quantity <= 0 {
        return Err(ValidationError::NonPositiveQuantity);
    }
    if event.price_ticks <= 0 {
        return Err(ValidationError::InvalidPrice);
    }
    Ok(())
}

/// Validates a single Level 2 price-level update (`quantity == 0` removes the level).
pub fn validate_price_level(level: &PriceLevel) -> Result<(), ValidationError> {
    if level.price_ticks <= 0 {
        return Err(ValidationError::InvalidPrice);
    }
    if level.quantity < 0 {
        return Err(ValidationError::NonPositiveQuantity);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trade(quantity: i64) -> TradeEvent {
        TradeEvent {
            header: EventHeader::new(
                1,
                1,
                1,
                Provider::Fixture,
                Environment::Simulation,
                DataStatus::Live,
            ),
            symbol_id: 1,
            timestamp_ns: 1,
            price_ticks: 42,
            quantity,
            aggressor_side: AggressorSide::Unknown,
        }
    }

    #[test]
    fn rejects_non_positive_quantities() {
        assert_eq!(
            validate_trade(&trade(0)),
            Err(ValidationError::NonPositiveQuantity)
        );
    }

    #[test]
    fn accepts_declared_valid_trade() {
        assert_eq!(validate_trade(&trade(1)), Ok(()));
    }
}

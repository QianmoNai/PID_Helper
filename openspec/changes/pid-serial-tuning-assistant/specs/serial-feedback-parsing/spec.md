## Capability Model

```mermaid
flowchart TD
    A[Incoming Byte Stream] --> B[Frame Buffer]
    B --> C{Frame Valid?}
    C -->|Yes| D[Extract target/actual]
    C -->|No| E[Discard or mark parse error]
    D --> F[Emit parsed sample]
```

## Requirement Summary

| Requirement | Purpose |
|---------|---------|
| Frame alignment | Prevent target and actual values from being parsed out of position |
| Data validation | Reject malformed or incomplete frames |
| Parse visibility | Count or surface parse failures without crashing the session |

## ADDED Requirements

### Requirement: Feedback frames are parsed deterministically
The application SHALL parse incoming serial feedback according to a fixed framing rule and extract target and actual values from their defined positions within each valid frame.

#### Scenario: Valid frame produces one sample
- **WHEN** the parser receives a complete feedback frame that matches the configured protocol
- **THEN** the parser emits exactly one sample containing the target value, actual value, and receive timestamp

#### Scenario: Back-to-back frames remain aligned
- **WHEN** the parser receives consecutive valid frames in a continuous byte stream
- **THEN** the parser preserves frame boundaries and emits samples in order without mixing fields across frames

### Requirement: Malformed feedback is filtered safely
The application MUST reject malformed, truncated, or out-of-spec feedback frames without mapping invalid bytes into target or actual values.

#### Scenario: Truncated frame is discarded
- **WHEN** the parser receives an incomplete frame that never reaches the minimum valid length
- **THEN** the parser discards the truncated data according to the framing strategy and does not emit a sample

#### Scenario: Invalid frame increments error visibility
- **WHEN** the parser encounters a frame with invalid markers, checksum failure, or out-of-range field encoding
- **THEN** the parser records a parse anomaly that can be surfaced to the user interface

## Capability Model

```mermaid
flowchart LR
    A[Parsed Samples] --> B[Rolling Buffer]
    B --> C[Chart Adapter]
    C --> D[target Line]
    C --> E[actual Line]
    C --> F[Latest Metrics]
```

## Requirement Summary

| Requirement | Purpose |
|---------|---------|
| Rolling chart | Continuously show recent control trend |
| Dual series display | Keep target and actual values visible together |
| Low-latency refresh | Update view fast enough for live tuning |

## ADDED Requirements

### Requirement: Real-time chart shows target and actual trends
The application SHALL maintain a rolling visualization of parsed target and actual values in two distinct line series.

#### Scenario: New sample extends chart
- **WHEN** a new parsed sample is received while the session is connected
- **THEN** the chart appends the target and actual values to the visible time window in arrival order

#### Scenario: Chart remains readable during continuous stream
- **WHEN** samples continue to arrive over time
- **THEN** the chart preserves a bounded recent history window instead of growing without limit

### Requirement: Visualization reflects data freshness
The application MUST expose the latest sample time or equivalent freshness indicator alongside the real-time chart.

#### Scenario: Latest sample metadata updates
- **WHEN** the chart receives a newly parsed sample
- **THEN** the UI updates the displayed freshness indicator to match that sample

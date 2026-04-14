## Capability Model

```mermaid
flowchart TD
    A[Enumerate Ports] --> B[Select Port]
    B --> C[Open Connection]
    C --> D[Connected]
    D --> E[Close Connection]
    D --> F[Reconnect]
    C --> G[Open Failed]
    F --> D
```

## Requirement Summary

| Requirement | Purpose |
|---------|---------|
| Port discovery | Present available serial ports for user selection |
| Connection lifecycle | Open, close, and reconnect with visible state changes |
| Status feedback | Surface connection and write availability to the UI |

## ADDED Requirements

### Requirement: User can manage serial connection lifecycle
The application SHALL enumerate available serial ports, allow the user to select a port configuration, and support explicit open, close, and reconnect actions.

#### Scenario: Open selected serial port
- **WHEN** the user selects a valid serial port and activates the open action
- **THEN** the application establishes a serial connection with the chosen parameters and updates the UI to a connected state

#### Scenario: Close active serial port
- **WHEN** the user activates the close action while a serial connection is active
- **THEN** the application closes the port, stops data streaming, and updates the UI to a disconnected state

### Requirement: Connection state is observable
The application MUST expose connection state transitions, including disconnected, connecting, connected, reconnecting, and failed, to the user interface.

#### Scenario: Connection failure is surfaced
- **WHEN** the application cannot open the selected serial port
- **THEN** the UI displays a failed connection state and retains enough context for the user to retry or choose a different port

#### Scenario: Unexpected disconnect is surfaced
- **WHEN** an active serial connection is lost unexpectedly
- **THEN** the UI displays a disconnected or reconnecting state and the application stops presenting the connection as writable

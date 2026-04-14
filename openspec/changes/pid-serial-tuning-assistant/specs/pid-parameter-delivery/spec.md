## Capability Model

```mermaid
flowchart TD
    A[Draft PID State] --> B[User Confirms Send]
    B --> C[Format Protocol Payload]
    C --> D[Write to Serial Port]
    D --> E{ACK or Local Result}
    E -->|Success| F[Update Applied PID State]
    E -->|Failure| G[Show Send Failure]
```

## Requirement Summary

| Requirement | Purpose |
|---------|---------|
| Explicit send | Require a deliberate action before device write |
| Protocol formatting | Send PID values in the device-defined format |
| Result feedback | Tell the user whether the update succeeded or failed |

## ADDED Requirements

### Requirement: PID parameters are sent only on explicit confirmation
The application SHALL transmit PID parameters to the device only after the user invokes the dedicated modify action.

#### Scenario: Editing alone does not send
- **WHEN** the user changes PID input values or sliders without invoking the modify action
- **THEN** the application does not write any PID payload to the serial port

#### Scenario: Modify action sends formatted payload
- **WHEN** the user invokes the modify action while the serial connection is writable
- **THEN** the application serializes the current draft PID values into the configured command format and writes that payload to the serial port

### Requirement: Send results are surfaced and stateful
The application MUST show sending, success, and failure outcomes for each PID delivery attempt.

#### Scenario: Successful delivery updates applied values
- **WHEN** a PID delivery attempt completes successfully based on protocol ACK or local write-success semantics
- **THEN** the UI marks the operation as successful and updates the applied PID values to match the transmitted draft values

#### Scenario: Failed delivery preserves draft values
- **WHEN** a PID delivery attempt fails because the connection is unavailable, the write fails, or the protocol times out
- **THEN** the UI marks the operation as failed and preserves the unsent or unconfirmed draft PID values for retry

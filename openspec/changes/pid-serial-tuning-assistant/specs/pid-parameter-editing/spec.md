## Capability Model

```mermaid
flowchart TD
    A[Initial P/I/D Inputs] --> B[Draft PID State]
    C[Slider Adjustments] --> B
    B --> D[Displayed Draft Values]
    E[Applied PID State] --> F[Restore Action]
    F --> B
```

## Requirement Summary

| Requirement | Purpose |
|---------|---------|
| Initial entry | Allow operator to set starting PID values |
| Fine adjustment | Support slider-based local tuning |
| Draft separation | Prevent edits from automatically applying to the device |

## ADDED Requirements

### Requirement: User can edit PID draft values locally
The application SHALL let the user enter initial P, I, and D values and refine them locally through fine-grained slider controls.

#### Scenario: Initial values populate draft state
- **WHEN** the user enters numeric P, I, and D values into the input controls
- **THEN** the application stores those values as the current draft PID set and reflects them in the editor UI

#### Scenario: Slider adjustment updates draft state only
- **WHEN** the user adjusts a PID slider
- **THEN** the application updates the draft PID value displayed in the UI without transmitting any serial write command

### Requirement: Draft and applied PID states are distinguished
The application MUST distinguish locally edited draft PID values from the most recently applied device PID values.

#### Scenario: Applied values remain visible during editing
- **WHEN** the user changes one or more draft PID values after a successful send
- **THEN** the UI continues to show the last applied PID values separately from the current draft values

#### Scenario: Restore discards unsent draft edits
- **WHEN** the user triggers a restore-to-applied action before sending new parameters
- **THEN** the draft PID values revert to the last applied PID values

# Outage Manager Trainer islanding and meters

## Request
Show whether units stay online after loss of a grid feed and display the simulated electrical readings.

## Behaviour
A surviving island unit turns grey. Its live conductors stay green. A unit trip opens its breaker and is recorded in the switching log. Restoring a feed does not restart the unit. An alternative grid path keeps the unit grid-connected.

## Model
The island needs positive active demand. Steady-state governor droop shares the MW mismatch, including losses, and estimates frequency. Reactive mismatch is shared by Mvar capability. The first connected generator sets the island reference voltage. Unit limits and reverse power can trip individual units. The exercise uses a 0.90–1.10 pu voltage range and a 57.5–62.5 Hz frequency range. These limits are illustrative. The trainer does not model relay timing, island synchronization or black start.

## Readings
Point to or focus a device or conductor on the one-line to see kV, Hz, MW, Mvar and amps. Inspect either terminal or use Metering for more detail. Dead terminals have zero voltage and no measurable frequency.

## Verification
Edge exercised the authenticated fixture and offline trainer, including indications, trip causes, saved setups and undo. The model tests cover surviving and unloaded islands, multiple units, alternate feeds, line losses, reverse power, limit trips and cascades.

## Scope
Only the Outage Manager practice simulator changed. No live equipment interface or backend changes are required.

## Delivery
The isolated release branch starts at 8f64394. The original workspace at 4e66721 has unresolved merges and a stale transformer test expectation. The release retains the test for the documented 30 / 45 / 60 MVA rating. The separately hosted worker needs its own deployment.

# SIGNAL-99 Crew desktop verification

Crew 0.14.1 manages the background receiver, the D1 window, and the Dan overlay. The background receiver handles events and sound even when the sidebar is closed. Control D1 and Dan separately in Settings. Reopen the D1 window from the sidebar or with ⌘⌥P, or use **Browser pager**.

D1 uses the Crew transparent panel and shares the receiver controls and event stream. Crew supplies the drag behavior and the default reopening position. Dan remembers its position while running, and Crew restores the display. The overlay shows the pending-page chalkboard.

See the [plugin guide](../README.md) for installation and smoke coverage.

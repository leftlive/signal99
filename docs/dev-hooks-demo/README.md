# Development hook verification

The recorded runs used Kiro CLI 3.6.2, v3 headless, and Node 24.22.3.

| Run | Recorded quick-regression result |
|---|---|
| Development agent Stop, read-only prompt | 44 passed, 0 failed |
| Development agent Stop, temporary liveness regression | 43 passed, 1 failed. The web suite returned 1 and the hook reported failure. The temporary change was reverted. |
| Workspace PostTaskExec, disposable spec task | 44 passed, 0 failed. The hook recorded `task: null`; the event was sufficient to establish the trigger. |

All three stream records reached an end-of-turn event. This captures the Kiro application outcome. Vitest child status, hook process status and Kiro process status are separate. The hook deliberately returns zero for a failed regression and stores the failure in its JSON result. A run that crashes, times out or ends without a result cannot be counted as a passing hook run.

See [trigger definitions, fixed test list and a limited-permission replay](../dev-hooks.md).

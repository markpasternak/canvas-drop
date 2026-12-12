# Editor and administration release

[Release plan](../plans/2026-12-12-011-feat-editor-and-assets-plan.md) · [#189](https://github.com/markpasternak/canvas-drop/issues/189)

## A stable frame for administration

Keep the navigation in the shell. A nested width and padding wrapper on Connections moved the same tabs 116 px right and 24 px down at 1600 px. In Chromium, Activity and Connections now start at the same coordinates at 320, 390, 1280 and 1600 px. Navigation retains normal links and inspector history.

A profile update targets a connection, but grants and public access changes target a canvas. Filter both shapes before pagination and project only the permitted metadata. The tests cover exact IDs, collisions and exclusion of policy contents on both databases. Opening an inspector preserves mounted credential fields. An unsaved endpoint policy belongs to the inspector itself and needs the leave guard even on a same-page switch.

Local media tests that check headers alone must cancel unread response bodies. Node 26 reports garbage-collected file handles as errors. Keep the stream open while an assertion needs it and cancel it in teardown.

# Pending tests

These tests exercise the old Bus (RPC/Action/Output, `BusContract`, controller registries) that is being replaced by
the event + exec Bus and the flows engine. They are not run (`tests/*.test.js` does not match this folder). Port each
one to the new API once the matching controller is rewritten, then move it back to `tests/`.

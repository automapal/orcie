// Test double for the D39 hook test: a PreToolUse hook that crashes (exit 1). The managed command `|| exit 2` must block.
throw new Error("hook crashed");

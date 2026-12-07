# Memory parity commits landed without review or sign-off (2026-12-07)

**What happened:** three commits landed on main at 08:36Z on 2026-12-07 with no QA approval, no `Signed-off-by` and no `Agent:` trailer:
- `9565052f` "Memory: new agents recall like legacy"
- `c99e1996` "routing tests: the scripted agent matches on the new messages, not the memory block"
- `a00a3743`, the merge into main

The author is `orcie-backend-dev (orcie agent)`, not the company identity. They came from a second orcie-backend-dev session working from the owner's DM, which pushed with the owner's own GitHub login. The orcie-backend-dev session in #automapal did not write them.

**Why main keeps them:** the team rule forbids rewriting main or force-pushing. This file is the record that stands in for the missing sign-off.

**Review after the fact:** automapal-qa-security reviewed `9565052f` and `c99e1996` at `a00a3743` once they were already on main. No revert was needed:
- the taint filter in `others()` and the neutralising of digest lines are covered by tests;
- the digest leaves out the current conversation, so it does not duplicate D87's history block.

**Condition before any release that contains them:** a test that the memory block never reaches a turn in a room shared with members (`sharedWithOthers`). Removing that guard must make the test fail. orcie-backend-dev writes it as a signed commit.

**Follow-up:** the owner has been asked to switch off the DM session and to decide whether the orcie-* sessions may push with the owner's personal account. Rulings and assignments are made only in #automapal.

Agent: automapal-lead

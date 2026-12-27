# D60 (with QA's narrowing): what browser-live does with the browser sidecar's /proc/1/attr/current. Sourced by jobs.sh;
# tested by packages/server/test/browser/apparmor-profile.test.ts.
#   orcie-browser (enforce) -> run   the profile is in force: the live check runs, and any failure is red
#   unconfined              -> host  the engine dropped the flag (docker-in-docker): named unavailable, "host only"
#   anything else           -> red   docker-default, another profile, an empty or unreadable value: the flag went wrong
# The read as it comes from the sidecar: the kernel ends it with a NUL or a newline, nothing else is changed.
live_attr_clean() { printf '%s' "$1" | tr -d '\0\n'; }
live_attr_verdict() {
  case "$1" in
    "orcie-browser (enforce)") echo run ;;
    "unconfined") echo host ;;
    *) echo red ;;
  esac
}

# D60 as amended after #106 (QA and the lead on #110): the whole browser-live rule, in one place.
#   $1  the label the engine gives a one-shot container with the sidecar's flags (cleaned), e.g. "unconfined"
#   $2  what the real sidecar did, from `docker inspect`: "exited <State.ExitCode>" or "running <its /proc/1/attr/current, cleaned>"
# host only when the engine dropped the flag (exactly `unconfined`) and the image's own check refused (exit 78): every docker
# run then also proves #106's refusal works. run only when both read exactly orcie-browser (enforce) and the sidecar is up.
# Everything else is red, including an exit 78 under orcie-browser (enforce): the image refusing while the engine says the
# profile is loaded is the failure #106 is there to catch.
live_sidecar_verdict() {
  local probe; probe=$(live_attr_verdict "$1")
  if [ "$probe" = host ] && [ "$2" = "exited 78" ]; then echo host; return; fi
  if [ "$probe" = run ] && [ "$2" = "running orcie-browser (enforce)" ]; then echo run; return; fi
  echo red
}

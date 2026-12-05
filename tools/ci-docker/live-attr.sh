# D60 (with QA's narrowing): what browser-live does with the browser sidecar's /proc/1/attr/current. Sourced by jobs.sh;
# tested by packages/server/test/apparmor-profile.test.ts.
#   orcie-browser (enforce) -> run   the profile is in force: the live check runs, and any failure is red
#   unconfined              -> host  the engine dropped the flag (docker-in-docker): named unavailable, "host only"
#   anything else           -> red   docker-default, another profile, an empty or unreadable value: the flag went wrong
live_attr_verdict() {
  case "$1" in
    "orcie-browser (enforce)") echo run ;;
    "unconfined") echo host ;;
    *) echo red ;;
  esac
}

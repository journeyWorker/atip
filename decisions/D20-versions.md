# D20. Versions, caller tolerance and `meta.contractVersion`

Date: 2026-10-31 to 2026-11-01 · Version: 1.1.0 · Where: 6.6, 9.1.2, 9.10.2, 15

Versions are `MAJOR.MINOR.PATCH` of `atip/1`, with the change classes of 15.1. Callers ignore unknown members of every object the contract defines, not only of reports. A tool declares its minor in `meta.contractVersion` and emits only what that minor defines. The published schemas stay closed for tools; callers read them open; members added after 1.0 carry `x-atip-since`. 1.1.0 changes 1.0.0's 15.1 once, stated in 15.9, because no conforming caller outside the two early adopters existed.

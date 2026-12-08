"""Coding agent for the Delulu pipeline.

Receives `handoff BRANCHED` from the Git agent, writes the code in an isolated sandbox following the
architecture from the Architecture agent, proves it with the repository's own build and tests, pushes to the
branch and hands `CODED` to the testing agent (with a copy to POA).

Standalone: it talks to POA only over HTTP (poa.msg/v1) and never imports `poa`.
"""

__version__ = "0.1.0"

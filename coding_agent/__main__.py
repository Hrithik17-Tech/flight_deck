"""python -m coding_agent serve | worker | detect <path>"""
from __future__ import annotations

import argparse
import json
import logging
import threading
from pathlib import Path


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(prog="coding_agent")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="inbound endpoint for POA")
    s.add_argument("--host", default="0.0.0.0")
    s.add_argument("--port", type=int, default=8090)
    s.add_argument("--with-worker", type=int, default=0, metavar="N", help="also run N worker threads")
    w = sub.add_parser("worker", help="claim and run coding jobs")
    w.add_argument("--concurrency", type=int, default=1)
    d = sub.add_parser("detect", help="show the toolchains found in a repository")
    d.add_argument("path")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    if a.cmd == "detect":
        from .toolchains import detect
        print(json.dumps([t.as_dict() for t in detect(Path(a.path))], indent=1))
        return

    from .config import Settings
    from .poa_client import Messenger
    from .store import Store
    settings = Settings.from_env()
    store = Store(settings.database_url)
    messenger = Messenger(settings, store)
    if a.cmd == "worker":
        from .worker import Worker
        Worker(settings, store, messenger).run_forever(a.concurrency)
        return
    import uvicorn
    from .server import create_app
    if a.with_worker:
        from .worker import Worker
        threading.Thread(target=Worker(settings, store, messenger).run_forever, args=(a.with_worker,),
                         daemon=True).start()
    uvicorn.run(create_app(settings, store, messenger), host=a.host, port=a.port)


if __name__ == "__main__":
    main()

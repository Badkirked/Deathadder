"""Tiny http.server with aggressive no-cache headers + ETag bypass.

iOS Safari and friends cache aggressively; this disables ALL caching for
this dev session so every page load fetches fresh.
"""
import os, sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

SERVE_DIR = os.path.dirname(os.path.abspath(__file__))


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # nuke all caching — every request is treated as new
        self.send_header("Cache-Control",
                         "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8770
    handler = partial(NoCacheHandler, directory=SERVE_DIR)
    ThreadingHTTPServer.allow_reuse_address = True
    with ThreadingHTTPServer(("0.0.0.0", port), handler) as srv:
        print(f"serving deathadder web2 on 0.0.0.0:{port} (no-cache)")
        srv.serve_forever()

#!/usr/bin/env python3
"""Serve the unchanged client-only prototype. Binds to loopback; no proxy."""
from argparse import ArgumentParser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SITE=Path(__file__).resolve().parents[1]/"site"
class Handler(SimpleHTTPRequestHandler):
    extensions_map={**SimpleHTTPRequestHandler.extensions_map, ".mjs":"text/javascript"}
    def end_headers(self):
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("X-Frame-Options","DENY")
        super().end_headers()
    def list_directory(self,path):
        self.send_error(403)
        return None

def server(port=0):
    return ThreadingHTTPServer(("127.0.0.1",port),partial(Handler,directory=str(SITE)))

if __name__=="__main__":
    p=ArgumentParser(description=__doc__)
    p.add_argument("--port",type=int,default=8804)
    with server(p.parse_args().port) as s:
        print(f"http://127.0.0.1:{s.server_port}/",flush=True)
        try: s.serve_forever()
        except KeyboardInterrupt: pass

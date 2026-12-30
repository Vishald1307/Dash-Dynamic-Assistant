"""Runs a script with every connection that leaves this laptop refused, asyncio on Windows included.

_local/run-backend-localonly.py patches socket.connect, but asyncio's Windows loop connects through
ConnectEx and never calls it. Usage: python local_only.py <script>
"""
import asyncio
import ipaddress
import os
import runpy
import sys


def local(address):
    host = address[0] if isinstance(address, tuple) else str(address)
    try:
        return host == "localhost" or ipaddress.ip_address(host.split("%")[0]).is_loopback
    except ValueError:
        return False


if sys.platform == "win32":
    _connect = asyncio.IocpProactor.connect

    def connect(self, conn, address):
        if not local(address):
            print(f"[local only] blocked {address[0]}", flush=True)
            raise ConnectionRefusedError(f"Local only: {address[0]} is blocked")
        return _connect(self, conn, address)

    asyncio.IocpProactor.connect = connect

script = sys.argv[1]
sys.path.insert(0, os.path.dirname(os.path.abspath(script)))
runpy.run_path(script, run_name="__main__")

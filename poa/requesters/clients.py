"""API clients of the Requester API. Configure with POA_API_CLIENTS="team-a:<token>,mochi:<token>".

The token authenticates the client (Authorization: Bearer <token>) and also derives the key POA signs webhooks with:
    key = sha256("poa-webhook:" + token);  X-POA-Signature: sha256=hex(hmac_sha256(key, f"{timestamp}.{body}"))
so a client can verify that an event came from POA without a second secret."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import os
import socket
from urllib.parse import urlparse


def clients() -> dict[str, str]:
    out = {}
    for pair in os.environ.get("POA_API_CLIENTS", "").split(","):
        if ":" in pair:
            name, token = pair.split(":", 1)
            if name.strip() and len(token.strip()) >= 16:      # short tokens are refused, not silently weak
                out[name.strip()] = token.strip()
    return out


def authenticate(authorization: str | None) -> str | None:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    tok = authorization[7:].strip()
    return next((name for name, t in clients().items() if hmac.compare_digest(t, tok)), None)


def webhook_key(client: str) -> bytes | None:
    token = clients().get(client)
    return hashlib.sha256(f"poa-webhook:{token}".encode()).digest() if token else None


def sign(client: str, timestamp: str, body: bytes) -> str:
    key = webhook_key(client) or b""
    return "sha256=" + hmac.new(key, timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()


def callback_problem(url: str) -> str | None:
    """None if the callback URL is acceptable. On hosted deployments, private and loopback targets are refused (SSRF)."""
    u = urlparse(url)
    if u.scheme not in ("https", "http") or not u.hostname:
        return "callback_url must be an http(s) URL"
    if os.environ.get("POA_SERVERLESS") == "1" or os.environ.get("POA_BLOCK_PRIVATE_CALLBACKS") == "1":
        if u.scheme != "https":
            return "callback_url must use https"
        try:
            addrs = {ai[4][0] for ai in socket.getaddrinfo(u.hostname, None)}
        except OSError:
            return f"callback host {u.hostname} does not resolve"
        for a in addrs:
            ip = ipaddress.ip_address(a)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return "callback_url points to a private or local address"
    return None

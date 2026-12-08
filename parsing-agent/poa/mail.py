"""E-mail as a requirement channel, both ways.

Inbound - three entry points, all landing in `process_raw` (exactly-once per Message-ID):
  * IMAP mailbox polling   POA_IMAP_HOST, POA_IMAP_USER, POA_IMAP_PASSWORD (env var holding the password),
                           POA_IMAP_FOLDER (INBOX), POA_IMAP_POLL_SECONDS (60). Local worker polls on its own; hosted
                           deployments call POST /api/inbound/email/poll from a scheduler (Vercel Cron, CRON_SECRET).
  * inbound-mail webhook   POST /api/inbound/email from SendGrid Inbound Parse (raw), Mailgun (body-mime), Postmark
                           (JSON) or any sender of raw MIME (message/rfc822). Token: POA_INBOUND_EMAIL_TOKEN.
  * .eml upload            the dashboard / intake API, like any other document.
  POA_EMAIL_ALLOWED_SENDERS ("@company.com,partner@x.com") limits who may create or change runs.

Outbound (optional) - POA_SMTP_HOST, POA_SMTP_PORT (587), POA_SMTP_USER, POA_SMTP_PASSWORD, POA_SMTP_FROM: for runs that
came in by e-mail, POA replies in the same thread with "[RUN-xxxxxx]" in the subject when it needs answers, needs an
approval, or finishes. A reply to that e-mail is routed back to the run by the triage sub-agent.
"""
from __future__ import annotations

import base64
import imaplib
import json
import os
import re
import smtplib
import threading
import uuid
from email.message import EmailMessage
from pathlib import Path
from typing import Callable

from .skills.email_triage import read_email, sender_allowed, triage

GITHUB_IN_BODY = re.compile(r"(?im)^\s*project\s*:\s*(https://github\.com/\S+)\s*$")


def _save(p, items: list[tuple[str, bytes]]) -> list[Path]:
    up = p.home / "uploads" / ("mail-" + uuid.uuid4().hex[:12])
    up.mkdir(parents=True, exist_ok=True)
    out = []
    for i, (name, data) in enumerate(items):
        dest = up / f"{i:02d}-{Path(name).name or 'part'}"
        dest.write_bytes(data)
        out.append(dest)
    return out


def process_raw(p, raw: bytes, channel: str, locked: Callable | None = None) -> dict:
    """Read, triage and act on one e-mail. `locked(rid, fn)` runs a mutation under the run's lock (server); without
    it the call is made directly (CLI). Returns the mail-log record."""
    locked = locked or (lambda rid, fn: fn())
    mail = read_email(raw)
    mid = mail["message_id"]
    if not p.store.mail_claim(mid, channel, mail["from"], mail["subject"], mail["sha256"]):
        rec = p.store.mail_get(mid) or {}
        return {**rec, "duplicate": True}
    try:
        p.store.put_blob(mail["sha256"], "email.eml", raw)
        if not sender_allowed(mail["from"], os.environ.get("POA_EMAIL_ALLOWED_SENDERS", "")):
            p.store.mail_update(mid, status="rejected", kind="sender_not_allowed",
                                detail=f"{mail['from']} is not in POA_EMAIL_ALLOWED_SENDERS")
            return p.store.mail_get(mid)
        tag = re.search(r"\[(RUN-[0-9A-F]{6})\]", mail["subject"])
        run_status = None
        if tag:
            try:
                run_status = p.store.run(tag.group(1))["status"]
            except Exception:
                run_status = None
        t = triage(mail, run_status)
        kind, rid, why = t["kind"], t.get("run_id", ""), "; ".join(t["reasons"])
        actor = f"email:{mail['from']}"
        text = mail["new_text"] or mail["text"]
        if kind in ("auto_reply", "bulk"):
            p.store.mail_update(mid, status="ignored", kind=kind, detail=why)
        elif kind == "needs_review":
            p.store.mail_update(mid, status="held", kind=kind, run_id=rid, detail=why)
        elif kind == "new_requirement":
            rid = start_run(p, mail, raw)
            p.store.mail_update(mid, status="done", kind=kind, run_id=rid, detail=why)
        elif kind == "clarification" and (p.store.run(rid)["status"] == "AWAITING_REQUESTER"
                                          or p.flow.open_ask(rid, blocking_only=False)):
            done = locked(rid, lambda: p.flow.answer_text(rid, text, actor))
            p.store.mail_update(mid, status="done", kind=kind, run_id=rid,
                                detail=(f"answered {done['id']}" if done else "could not read an answer; asked again"))
        elif kind == "clarification":
            note = text + (f"\n\n(attachments: {', '.join(a['filename'] for a in mail['attachments'])})"
                           if mail["attachments"] else "")
            locked(rid, lambda: p.clarify(rid, note, actor))
            p.store.mail_update(mid, status="done", kind=kind, run_id=rid, detail=why)
        elif kind == "change_request":
            files = _save(p, [(a["filename"], a["data"]) for a in mail["attachments"]])
            locked(rid, lambda: p.change_requirements(rid, text, actor, files=files))
            p.store.mail_update(mid, status="done", kind=kind, run_id=rid, detail=why)
        else:                                                            # comment
            p.store.log_event(rid, "email", actor, f"e-mail: {mail['subject']}: {text[:1500]}")
            p.store.mail_update(mid, status="done", kind=kind, run_id=rid, detail=why)
    except Exception as e:                                               # recorded; a retry may reclaim it later
        p.store.mail_update(mid, status="error", detail=f"{type(e).__name__}: {e}"[:2000])
    return p.store.mail_get(mid)


def start_run(p, mail: dict, raw: bytes, mid: str | None = None) -> str:
    """A new run from an e-mail: the message itself (body) plus every attachment go through the parser sub-agents.
    A line "Project: https://github.com/owner/repo" in the body attaches that repository for gap analysis."""
    files = _save(p, [("message.eml", raw)] + [(a["filename"], a["data"]) for a in mail["attachments"]])
    archive = None
    m = GITHUB_IN_BODY.search(mail["text"])
    if m:
        from .intel.archive import ArchiveError, from_github
        try:
            archive = from_github(m.group(1).rstrip(".,;)"))
        except ArchiveError:
            archive = None                                               # the run still starts; noted below
    title = mail["subject"].strip() or f"E-mail from {mail['from_name'] or mail['from']}"
    rid = p.start(title[:200], files, [], None, channel="email", requester=mail["from"], project_archive=archive)
    if m and archive is None:
        p.store.log_event(rid, "run", "email", f"could not download the project named in the e-mail: {m.group(1)}")
    return rid


def release(p, message_id: str, locked: Callable | None = None) -> dict:
    """A human decided that a held e-mail is a new requirement: start the run from the stored original."""
    rec = p.store.mail_get(message_id)
    if not rec or rec["status"] != "held":
        raise ValueError("only held e-mails can be released")
    blob = p.store.get_blob(rec["raw_sha256"])
    if blob is None:
        raise ValueError("the original e-mail is no longer stored")
    raw = blob[1]
    rid = start_run(p, read_email(raw), raw)
    p.store.mail_update(message_id, status="done", kind="new_requirement", run_id=rid, detail="released by a human")
    return p.store.mail_get(message_id)


# ---------------------------------------------------------------------- inbound webhook payloads
def raw_from_webhook(content_type: str, body: bytes, form: dict | None = None) -> bytes:
    """Raw MIME from the payload formats of common inbound-mail services."""
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct in ("message/rfc822", "text/plain", "application/octet-stream"):
        return body
    if form is not None:                                                 # multipart: SendGrid raw / Mailgun mime
        for key in ("email", "body-mime", "mime", "raw"):
            if form.get(key):
                v = form[key]
                return v if isinstance(v, bytes) else str(v).encode("utf-8")
        raise ValueError("form payload has no raw MIME field (email / body-mime)")
    data = json.loads(body or b"{}")
    if data.get("raw_base64"):
        return base64.b64decode(data["raw_base64"])
    if data.get("RawEmail"):
        return base64.b64decode(data["RawEmail"]) if not str(data["RawEmail"]).startswith("From") else \
            str(data["RawEmail"]).encode()
    if "From" in data or "from" in data:                                 # Postmark-style JSON: rebuild a message
        msg = EmailMessage()
        msg["From"] = data.get("From") or data.get("from")
        msg["To"] = data.get("To") or data.get("to") or ""
        msg["Subject"] = data.get("Subject") or data.get("subject") or ""
        if data.get("MessageID") or data.get("message_id"):
            msg["Message-ID"] = f"<{(data.get('MessageID') or data.get('message_id')).strip('<>')}>"
        for h in data.get("Headers", []) or []:
            if h.get("Name", "").lower() in ("in-reply-to", "references", "auto-submitted", "list-unsubscribe"):
                msg[h["Name"]] = h.get("Value", "")
        msg.set_content(data.get("TextBody") or data.get("text") or "")
        for a in data.get("Attachments", []) or data.get("attachments", []) or []:
            content = base64.b64decode(a.get("Content") or a.get("content_base64") or "")
            maintype, _, subtype = (a.get("ContentType") or "application/octet-stream").partition("/")
            msg.add_attachment(content, maintype=maintype, subtype=subtype or "octet-stream",
                               filename=a.get("Name") or a.get("filename") or "attachment")
        return bytes(msg)
    raise ValueError("unrecognised inbound e-mail payload")


# ---------------------------------------------------------------------- IMAP polling
def imap_configured() -> bool:
    return bool(os.environ.get("POA_IMAP_HOST") and os.environ.get("POA_IMAP_USER"))


def poll_imap(p, locked: Callable | None = None, limit: int = 20) -> dict:
    """Fetch unseen messages, process each exactly once, then mark it seen. Guarded by a database lease, so two
    pollers (two processes, or a cron firing while the last poll still runs) never fetch the same mailbox at once."""
    if not imap_configured():
        return {"configured": False, "processed": []}
    owner = uuid.uuid4().hex
    if not p.store.try_lease("MAIL-POLL", owner, 280):
        return {"configured": True, "busy": True, "processed": []}
    out = []
    try:
        host = os.environ["POA_IMAP_HOST"]
        port = int(os.environ.get("POA_IMAP_PORT", "993"))
        conn = imaplib.IMAP4_SSL(host, port, timeout=30)
        try:
            password = os.environ.get(os.environ.get("POA_IMAP_PASSWORD_ENV", "POA_IMAP_PASSWORD"), "")
            conn.login(os.environ["POA_IMAP_USER"], password)
            conn.select(os.environ.get("POA_IMAP_FOLDER", "INBOX"))
            typ, data = conn.search(None, "UNSEEN")
            ids = (data[0].split() if typ == "OK" and data and data[0] else [])[:limit]
            for num in ids:
                typ, parts = conn.fetch(num, "(BODY.PEEK[])")               # PEEK: not marked seen until processed
                raw = next((x[1] for x in parts if isinstance(x, tuple)), None) if typ == "OK" else None
                if not raw:
                    continue
                rec = process_raw(p, raw, "imap", locked)
                out.append({k: rec.get(k) for k in ("message_id", "status", "kind", "run_id", "duplicate")})
                if rec.get("status") != "error":
                    conn.store(num, "+FLAGS", "\\Seen")
        finally:
            try:
                conn.logout()
            except Exception:
                pass
    finally:
        p.store.release_lease("MAIL-POLL", owner)
    return {"configured": True, "processed": out}


class MailPoller:
    """Background IMAP polling for the long-running server (not used on serverless hosts)."""

    def __init__(self, p, locked: Callable, interval: float | None = None):
        self.p, self.locked = p, locked
        self.interval = interval or float(os.environ.get("POA_IMAP_POLL_SECONDS", "60"))
        self._stop = threading.Event()
        self.last: dict = {}

    def start(self):
        if imap_configured():
            threading.Thread(target=self._loop, daemon=True, name="poa-mail").start()

    def stop(self):
        self._stop.set()

    def _loop(self):
        while not self._stop.is_set():
            try:
                self.last = poll_imap(self.p, self.locked)
            except Exception as e:  # noqa: BLE001 - a mailbox outage must not stop POA
                self.last = {"error": f"{type(e).__name__}: {e}"}
            self._stop.wait(self.interval)


# ---------------------------------------------------------------------- outbound replies (SMTP, optional)
OUTBOUND = {"INTAKE_REVIEW": "a source could not be read reliably",
            "AWAITING_CLARIFICATION": "POA needs a few answers before planning",
            "AWAITING_PLAN_APPROVAL": "the plan is ready for approval in the dashboard",
            "AWAITING_REQUESTER": "POA needs your choice before it continues",
            "NEEDS_ATTENTION": "some tasks are blocked and need a decision",
            "COMPLETED": "all work was delivered and independently verified"}


class EmailReplier:
    """store.on_status hook: answers e-mail requesters in their thread. Sending runs on a background thread and
    failures only become run events, so a mail server outage never blocks the workflow."""

    def __init__(self, p):
        self.p = p
        self.host = os.environ.get("POA_SMTP_HOST", "")
        self.sender = os.environ.get("POA_SMTP_FROM") or os.environ.get("POA_SMTP_USER", "")

    @classmethod
    def from_env(cls, p) -> "EmailReplier | None":
        return cls(p) if os.environ.get("POA_SMTP_HOST") and (os.environ.get("POA_SMTP_FROM") or
                                                              os.environ.get("POA_SMTP_USER")) else None

    def message(self, rid: str, new: str) -> EmailMessage | None:
        settings = self.p.settings(rid)
        to = settings.get("requester", "")
        if settings.get("channel") != "email" or "@" not in to or new not in OUTBOUND:
            return None
        run = self.p.store.run(rid)
        lines = [f"Hello,", "", f"Your request \"{run['title']}\" ({rid}): {OUTBOUND[new]}.", ""]
        if new == "AWAITING_CLARIFICATION":
            from .contracts import RequirementSet
            reqs = self.p.store.get(rid, "requirements", RequirementSet)
            for q in (reqs.clarification_reasons if reqs else []):
                lines.append(f"  - {q}")
            lines += ["", "Reply to this e-mail with your answers (keep the [RUN-…] tag in the subject)."]
        if new == "AWAITING_REQUESTER":
            a = self.p.flow.open_ask(rid)
            if a:
                lines.append(a["question"])
                lines += [f"  {i}. {o['label']}" + (f" ({o['detail']})" if o.get("detail") else "") for i, o in enumerate(a["options"], 1)]
                lines += ["", "Reply with the numbers you choose (for example \"1, 3\"), \"all\" or \"none\"."
                          if a["multi"] else "Reply with one number" + (" or write your answer." if a["allow_text"] else ".")]
        public = os.environ.get("POA_PUBLIC_URL", "")
        if public:
            lines += ["", f"Details: {public.rstrip('/')}/#/runs/{rid}"]
        msg = EmailMessage()
        msg["From"], msg["To"] = self.sender, to
        msg["Subject"] = f"[{rid}] {run['title']}"
        msg["Auto-Submitted"] = "auto-replied"                    # so other robots do not answer it
        msg.set_content("\n".join(lines + ["", "-- ", "POA (Parsing & Orchestration Agent)"]))
        return msg

    def __call__(self, rid: str, old: str, new: str, reason: str) -> None:
        try:
            msg = self.message(rid, new)
        except Exception:
            return
        if msg is not None:
            threading.Thread(target=self._send, args=(rid, msg), daemon=True).start()

    def _send(self, rid: str, msg: EmailMessage) -> None:
        try:
            with smtplib.SMTP(self.host, int(os.environ.get("POA_SMTP_PORT", "587")), timeout=20) as s:
                s.starttls()
                if os.environ.get("POA_SMTP_USER"):
                    s.login(os.environ["POA_SMTP_USER"], os.environ.get("POA_SMTP_PASSWORD", ""))
                s.send_message(msg)
            self.p.store.log_event(rid, "email", "poa", f"e-mail sent to {msg['To']}: {msg['Subject']}")
        except Exception as e:  # noqa: BLE001
            self.p.store.log_event(rid, "email", "poa", f"e-mail to {msg['To']} failed: {type(e).__name__}: {e}"[:500])

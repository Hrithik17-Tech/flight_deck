"""E-mail reader and triage sub-agents (deterministic).

`read_email` turns raw MIME into the parts POA needs: sender, subject, thread headers, the new text of the message
(quoted history and signatures stripped), and attachments. `triage` decides what the e-mail is:

  new_requirement    a new request: becomes a new run (body + every attachment through the parser sub-agents)
  clarification      a reply on a run that waits for answers (subject carries [RUN-xxxxxx]): answers Gate A
  change_request     a reply on a run that is past planning: a requirement change (delta analysis, Gate B)
  comment            a reply on a run that needs nothing right now: kept on the run's activity log
  auto_reply / bulk  out-of-office, bounces, newsletters: ignored
  needs_review       cannot tell safely: held in the inbox for a human

Approvals are never taken from e-mail: the From header can be forged, so plan and design approvals stay in the
dashboard (or the authenticated requester API).
"""
from __future__ import annotations

import email
import email.policy
import hashlib
import re
from email.utils import getaddresses, parseaddr

RUN_TAG = re.compile(r"\[(RUN-[0-9A-F]{6})\]")
NEED = re.compile(r"\b(must|shall|should|need(?:s|ed)? to|required|requirement|please (?:add|build|create|change|make)|"
                  r"we want|would like|feature|request)\b", re.IGNORECASE)
CHANGE_WORDS = re.compile(r"\b(change|instead|no longer|drop|remove|add|also|update|replace|modify|new requirement)\b",
                          re.IGNORECASE)
WAITING_ANSWERS = {"AWAITING_CLARIFICATION", "AWAITING_REQUESTER"}
CHANGEABLE = {"CONTRACTS_ISSUED", "EXECUTING", "NEEDS_ATTENTION", "COMPLETED", "COMPLETED_WITH_ISSUES"}
REANALYSABLE = {"REQUIREMENTS_ACCEPTED", "GAP_ANALYSED", "AWAITING_PLAN_APPROVAL", "PLAN_INVALID"}
MAX_ATTACHMENTS = 20


def _html_to_text(html: str) -> str:
    from ..intake.parsers import html_text
    return html_text(html.encode("utf-8"))[0]


def strip_quoted(text: str) -> str:
    """Keep only what the sender wrote in this message: drop quoted history ("> ..." and everything after
    "On <date>, <name> wrote:" / "-----Original Message-----" / Outlook "From: ... Sent:") and the signature."""
    lines = text.replace("\r\n", "\n").split("\n")
    out = []
    for i, line in enumerate(lines):
        s = line.strip()
        if re.match(r"^On .{4,200}wrote:\s*$", s) or re.match(r"^-{2,}\s*Original Message\s*-{2,}$", s, re.I) or \
                (re.match(r"^From:\s", s) and any(re.match(r"^(Sent|Date):\s", x.strip()) for x in lines[i + 1:i + 4])):
            break
        if s == "--" or s == "-- ":                                       # signature delimiter
            break
        if s.startswith(">"):
            continue
        out.append(line)
    return "\n".join(out).strip()


def read_email(raw: bytes) -> dict:
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    body = msg.get_body(preferencelist=("plain", "html"))
    text = ""
    if body is not None:
        try:
            text = body.get_content()
        except (LookupError, UnicodeDecodeError):
            text = body.get_payload(decode=True).decode("utf-8", "replace")
        if body.get_content_type() == "text/html":
            text = _html_to_text(text)
    attachments = []
    for part in msg.iter_attachments():
        name = part.get_filename()
        data = part.get_payload(decode=True)
        if name and data and len(attachments) < MAX_ATTACHMENTS:
            attachments.append({"filename": re.sub(r"[\\/:*?\"<>|]+", "_", name)[:150], "data": data})
    sender = parseaddr(str(msg.get("from", "")))
    headers = {k.lower(): str(v) for k, v in msg.items()}
    mid = (headers.get("message-id") or "").strip()
    if not mid:                                                    # stable id for de-duplication anyway
        mid = "<sha256-" + hashlib.sha256(raw).hexdigest()[:32] + "@poa>"
    return {"message_id": mid[:300], "from_name": sender[0], "from": sender[1].lower(), "subject": str(msg.get("subject", "")),
            "to": [a for _, a in getaddresses([headers.get("to", "")])], "date": headers.get("date", ""),
            "in_reply_to": headers.get("in-reply-to", ""), "references": headers.get("references", ""),
            "text": text, "new_text": strip_quoted(text), "attachments": attachments,
            "auto_submitted": headers.get("auto-submitted", "no").lower() not in ("", "no"),
            "bulk": "list-unsubscribe" in headers or headers.get("precedence", "").lower() in ("bulk", "list", "junk"),
            "sha256": hashlib.sha256(raw).hexdigest()}


def sender_allowed(sender: str, allowed: str) -> bool:
    """`allowed`: comma list of addresses or @domains; empty = everyone."""
    rules = [r.strip().lower() for r in allowed.split(",") if r.strip()]
    if not rules:
        return True
    return any(sender == r or (r.startswith("@") and sender.endswith(r)) for r in rules)


def triage(mail: dict, run_status: str | None = None) -> dict:
    """`run_status`: status of the run named in the subject tag, if any (None = no tag or unknown run)."""
    subject, text = mail.get("subject", ""), mail.get("new_text") or mail.get("text", "")
    reasons = []
    if mail.get("auto_submitted") or re.search(r"\b(out of (the )?office|automatic reply|auto-?reply|undeliverable|"
                                               r"delivery status notification)\b", subject, re.I) \
            or mail.get("from", "").startswith(("mailer-daemon", "postmaster", "no-reply", "noreply")):
        return {"kind": "auto_reply", "reasons": ["automatic message (auto-reply, bounce or no-reply sender)"]}
    if mail.get("bulk"):
        return {"kind": "bulk", "reasons": ["mailing list / newsletter headers"]}
    tag = RUN_TAG.search(subject)
    if tag:
        rid = tag.group(1)
        if run_status is None:
            return {"kind": "needs_review", "run_id": rid, "reasons": [f"subject names {rid}, which does not exist"]}
        if not text.strip() and not mail.get("attachments"):
            return {"kind": "comment", "run_id": rid, "reasons": ["reply without new text"]}
        if run_status in WAITING_ANSWERS:
            return {"kind": "clarification", "run_id": rid, "reasons": [f"{rid} is waiting for answers"]}
        if run_status in REANALYSABLE:
            return {"kind": "clarification", "run_id": rid,
                    "reasons": [f"{rid} is before execution: the reply is added as a clarification and re-analysed"]}
        if run_status in CHANGEABLE and (CHANGE_WORDS.search(text) or mail.get("attachments")):
            return {"kind": "change_request", "run_id": rid, "reasons": [f"{rid} is past planning and the reply changes it"]}
        return {"kind": "comment", "run_id": rid, "reasons": [f"{rid} is {run_status}; kept as a comment"]}
    if mail.get("attachments"):
        reasons.append(f"{len(mail['attachments'])} attachment(s)")
    if NEED.search(subject + "\n" + text):
        reasons.append("states a need")
    if reasons and len((text + subject).split()) >= 5 or mail.get("attachments"):
        return {"kind": "new_requirement", "reasons": reasons or ["attachments"]}
    return {"kind": "needs_review", "reasons": ["no attachment and no stated need: a human decides"]}

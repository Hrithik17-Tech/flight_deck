"""Outbound notifications. Only e-mail is supported."""
import smtplib
from email.message import EmailMessage

SMTP_HOST = "smtp.internal"


def send_email(to: str, subject: str, body: str) -> None:
    msg = EmailMessage()
    msg["To"], msg["Subject"] = to, subject
    msg.set_content(body)
    with smtplib.SMTP(SMTP_HOST) as s:
        s.send_message(msg)

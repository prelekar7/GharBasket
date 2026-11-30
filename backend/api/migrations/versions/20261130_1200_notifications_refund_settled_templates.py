"""notifications: app copy (en/hi/mr) for a settled refund to source
(`billing.refund_to_source_settled`, M5 §3.3, M11 §3.1 event map)

Revision ID: 9b1e4c7d2a30
Revises: 62fbbb57a10c
Create Date: 2026-11-30 12:00:00.000000+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "9b1e4c7d2a30"
down_revision: str | Sequence[str] | None = "62fbbb57a10c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (kind, locale, (title, body)). {amount} is the whole refund; for a partial one {sent} reached
# the bank or UPI and {kept} is back in the wallet. Reviewed by Rhythm Thakur and Manish Raje
# before release (M11 §9); edits go through PUT /v1/admin/notification-templates.
PROCESSED = "billing.refund_to_source_settled.processed"
PARTLY = "billing.refund_to_source_settled.partly_failed"
FAILED = "billing.refund_to_source_settled.failed"
COPY: list[tuple[str, str, tuple[str, str]]] = [
    (
        PROCESSED,
        "en-IN",
        (
            "Refund sent: {amount}",
            "Your bank or UPI app shows it within 5 to 7 working days, usually sooner.",
        ),
    ),
    (
        PROCESSED,
        "hi-IN",
        (
            "रिफ़ंड भेजा गया: {amount}",
            "यह 5 से 7 कामकाजी दिनों में, अक्सर उससे पहले, आपके बैंक या UPI ऐप में दिखेगा।",
        ),
    ),
    (
        PROCESSED,
        "mr-IN",
        (
            "रिफंड पाठवला: {amount}",
            "हा 5 ते 7 कामकाजाच्या दिवसांत, बहुतेक वेळा त्याआधीच, तुमच्या बँकेत किंवा UPI ॲपमध्ये दिसेल.",
        ),
    ),
    (
        PARTLY,
        "en-IN",
        (
            "Refund sent: {sent}",
            "{kept} could not go back to your bank or UPI, so it is in your wallet again. "
            "You can use it or ask for it back.",
        ),
    ),
    (
        PARTLY,
        "hi-IN",
        (
            "रिफ़ंड भेजा गया: {sent}",
            "{kept} आपके बैंक या UPI में वापस नहीं जा सका, इसलिए वह फिर से आपके वॉलेट में है। "
            "आप उसे इस्तेमाल कर सकते हैं या फिर से वापस माँग सकते हैं।",
        ),
    ),
    (
        PARTLY,
        "mr-IN",
        (
            "रिफंड पाठवला: {sent}",
            "{kept} तुमच्या बँकेत किंवा UPI मध्ये परत जाऊ शकले नाहीत, म्हणून ते पुन्हा तुमच्या "
            "वॉलेटमध्ये आहेत. तुम्ही ते वापरू शकता किंवा पुन्हा परत मागू शकता.",
        ),
    ),
    (
        FAILED,
        "en-IN",
        (
            "Refund didn't go through",
            "{amount} could not go back to your bank or UPI, so it is in your wallet again. "
            "You can use it or ask for it back.",
        ),
    ),
    (
        FAILED,
        "hi-IN",
        (
            "रिफ़ंड नहीं हो सका",
            "{amount} आपके बैंक या UPI में वापस नहीं जा सका, इसलिए वह फिर से आपके वॉलेट में है। "
            "आप उसे इस्तेमाल कर सकते हैं या फिर से वापस माँग सकते हैं।",
        ),
    ),
    (
        FAILED,
        "mr-IN",
        (
            "रिफंड होऊ शकला नाही",
            "{amount} तुमच्या बँकेत किंवा UPI मध्ये परत जाऊ शकले नाहीत, म्हणून ते पुन्हा तुमच्या "
            "वॉलेटमध्ये आहेत. तुम्ही ते वापरू शकता किंवा पुन्हा परत मागू शकता.",
        ),
    ),
]

templates = sa.table(
    "templates",
    sa.column("kind", sa.String),
    sa.column("channel", sa.String),
    sa.column("locale", sa.String),
    sa.column("version", sa.SmallInteger),
    sa.column("title", sa.String),
    sa.column("body", sa.String),
    sa.column("active", sa.Boolean),
    schema="notifications",
)


def upgrade() -> None:
    op.bulk_insert(
        templates,
        [
            {
                "kind": kind,
                "channel": "app",
                "locale": locale,
                "version": 1,
                "title": title,
                "body": body,
                "active": True,
            }
            for kind, locale, (title, body) in COPY
        ],
    )


def downgrade() -> None:
    # Every version of the three, including ones saved later through the console.
    op.execute(templates.delete().where(templates.c.kind.in_([PROCESSED, PARTLY, FAILED])))

from datetime import date

import pytest

from app.leave import InsufficientBalance, LeaveRequest, check_leave_balance
from app.store import Employee


def test_balance_check_rejects_excess():
    e = Employee(1, "A", "a@x", 2, "m@x", "Eng", {"casual": 1})
    with pytest.raises(InsufficientBalance):
        check_leave_balance(e, LeaveRequest(employee_id=1, start_date=date(2026, 1, 1), end_date=date(2026, 1, 3),
                                            leave_type="casual"))

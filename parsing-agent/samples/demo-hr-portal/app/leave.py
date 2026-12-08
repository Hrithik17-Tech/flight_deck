"""Leave requests: submission with balance check and single-level manager approval."""
from datetime import date

from pydantic import BaseModel

from .notifications import send_email
from .store import Employee, get_request, save_request


class LeaveRequest(BaseModel):
    employee_id: int
    start_date: date
    end_date: date
    leave_type: str          # "casual" | "sick" | "earned"
    reason: str = ""


class InsufficientBalance(Exception):
    pass


def leave_days(req: LeaveRequest) -> int:
    return (req.end_date - req.start_date).days + 1


def check_leave_balance(employee: Employee, req: LeaveRequest) -> None:
    """Reject the request if the employee does not have enough balance for this leave type."""
    balance = employee.balances.get(req.leave_type, 0)
    if leave_days(req) > balance:
        raise InsufficientBalance(f"requested {leave_days(req)} days, balance is {balance}")


def submit_leave_request(employee: Employee, req: LeaveRequest) -> dict:
    check_leave_balance(employee, req)
    record = save_request({"employee_id": employee.id, "manager_id": employee.manager_id, "status": "PENDING",
                           "days": leave_days(req), **req.model_dump()})
    send_email(employee.manager_email, "Leave request pending", f"{employee.name} requested {leave_days(req)} days")
    return record


def approve_leave_request(request_id: int, approver_id: int) -> dict:
    record = get_request(request_id)
    if record["manager_id"] != approver_id:
        raise PermissionError("only the reporting manager can approve")
    record["status"] = "APPROVED"
    save_request(record)
    send_email(record["employee_email"], "Leave approved", f"Your leave request {request_id} was approved")
    return record


def reject_leave_request(request_id: int, approver_id: int, reason: str) -> dict:
    record = get_request(request_id)
    if record["manager_id"] != approver_id:
        raise PermissionError("only the reporting manager can reject")
    record["status"] = "REJECTED"
    record["rejection_reason"] = reason
    save_request(record)
    return record

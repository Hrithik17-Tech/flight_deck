from fastapi import FastAPI, HTTPException

from .leave import LeaveRequest, approve_leave_request, reject_leave_request, submit_leave_request
from .store import get_employee, list_employees

app = FastAPI(title="HR Portal")


@app.get("/employees")
def employees():
    return list_employees()


@app.post("/leave-requests")
def create_leave_request(req: LeaveRequest):
    employee = get_employee(req.employee_id)
    if employee is None:
        raise HTTPException(404, "employee not found")
    return submit_leave_request(employee, req)


@app.post("/leave-requests/{request_id}/approve")
def approve(request_id: int, approver_id: int):
    return approve_leave_request(request_id, approver_id)


@app.post("/leave-requests/{request_id}/reject")
def reject(request_id: int, approver_id: int, reason: str):
    return reject_leave_request(request_id, approver_id, reason)

"""In-memory persistence used by the API (the SQL schema in db/ is the production model)."""
from dataclasses import dataclass, field


@dataclass
class Employee:
    id: int
    name: str
    email: str
    manager_id: int | None
    manager_email: str
    department: str
    balances: dict[str, int] = field(default_factory=dict)


_EMPLOYEES: dict[int, Employee] = {}
_REQUESTS: dict[int, dict] = {}


def list_employees() -> list[Employee]:
    return list(_EMPLOYEES.values())


def get_employee(employee_id: int) -> Employee | None:
    return _EMPLOYEES.get(employee_id)


def get_request(request_id: int) -> dict:
    return _REQUESTS[request_id]


def save_request(record: dict) -> dict:
    record.setdefault("id", len(_REQUESTS) + 1)
    _REQUESTS[record["id"]] = record
    return record

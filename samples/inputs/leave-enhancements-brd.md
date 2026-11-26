# BRD: Leave Management Enhancements

Version 1.2 — HR Operations

## 1. Background

Employees and HR currently track long leaves by email because the portal only supports a single manager approval. HR wants visibility and control over long absences and a monthly overview for payroll.

## 2. Objectives

- Give HR control over long absences before they are confirmed.
- Reduce manual effort in preparing the monthly leave summary for payroll.

## 3. Requirements

### 3.1 Two-level approval

Leave requests longer than 3 working days must be approved by the reporting manager first and then by an HR approver. Requests of 3 days or less keep the current single manager approval.

If either approver rejects the request, the request is rejected and the employee is informed with the reason.

### 3.2 Balance check

The system must not allow an employee to submit a request that exceeds the available balance for the selected leave type.

### 3.3 Notifications

The employee must receive an email when the request is approved or rejected, including the rejection reason.

### 3.4 Half-day leave

Employees must be able to apply for a half day (morning or afternoon). A half day consumes 0.5 days of balance.

### 3.5 Monthly leave report

HR must be able to download a monthly report (CSV) listing every approved leave in the month per employee, with leave type and number of days, by the 2nd working day of the following month.

### 3.6 Carry-forward

Unused earned leave should be carried forward to the next year as per policy.

## 4. Out of scope

- Mobile app changes.
- Integration with the external payroll system (HR uploads the CSV manually).

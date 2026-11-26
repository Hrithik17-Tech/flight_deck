CREATE TABLE dbo.Employees (
    EmployeeId INT PRIMARY KEY,
    Name NVARCHAR(200) NOT NULL,
    Email NVARCHAR(200) NOT NULL,
    ManagerId INT NULL,
    Department NVARCHAR(100) NOT NULL
);
GO
CREATE TABLE dbo.LeaveBalances (
    EmployeeId INT NOT NULL,
    LeaveType NVARCHAR(20) NOT NULL,
    Balance INT NOT NULL,
    PRIMARY KEY (EmployeeId, LeaveType)
);
GO
CREATE TABLE dbo.LeaveRequests (
    RequestId INT IDENTITY PRIMARY KEY,
    EmployeeId INT NOT NULL,
    StartDate DATE NOT NULL,
    EndDate DATE NOT NULL,
    LeaveType NVARCHAR(20) NOT NULL,
    Status NVARCHAR(20) NOT NULL,
    ApproverId INT NULL
);
GO
CREATE OR ALTER PROCEDURE dbo.usp_ApproveLeave @RequestId INT, @ApproverId INT
AS
BEGIN
    UPDATE dbo.LeaveRequests SET Status = 'APPROVED', ApproverId = @ApproverId WHERE RequestId = @RequestId;
    UPDATE b SET b.Balance = b.Balance - (DATEDIFF(day, r.StartDate, r.EndDate) + 1)
    FROM dbo.LeaveBalances b JOIN dbo.LeaveRequests r ON r.EmployeeId = b.EmployeeId AND r.LeaveType = b.LeaveType
    WHERE r.RequestId = @RequestId;
END
GO

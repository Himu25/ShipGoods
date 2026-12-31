"use client";

import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import moment from "moment";
import { Alert, Button, Table, Tag } from "antd";
import { useSelector } from "react-redux";

const when = (date) => moment(date).format("D MMM YYYY, h:mm a");
const roles = { user: "Customer", driver: "Driver", admin: "Admin" };
const columns = [
  { title: "Name", dataIndex: "name" },
  {
    title: "Role", dataIndex: "role", render: (role) => <Tag>{roles[role]}</Tag>,
    filters: Object.entries(roles).map(([value, text]) => ({ value, text })), onFilter: (value, user) => user.role === value,
  },
  { title: "Last login", dataIndex: "lastLoginAt", render: (date) => (date ? when(date) : "Not recorded") },
  { title: "Joined", dataIndex: "joinedAt", render: when },
];

export default function UserList() {
  const { token } = useSelector((state) => state.auth);
  const [users, setUsers] = useState(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setError(false);
    try {
      const { data } = await axios.get(process.env.NEXT_PUBLIC_API_BASE_URL + "/api/admin/users", {
        headers: { Authorization: `Bearer ${token}` }, timeout: 12000,
      });
      setUsers(data.users);
    } catch {
      setError(true);
    }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <h1 className="mb-4 text-2xl font-bold text-slate-900">Users</h1>
      {error && <Alert className="mb-4" type="error" message="Couldn’t load users." action={<Button size="small" onClick={load}>Retry</Button>} />}
      {!error && <Table rowKey="_id" columns={columns} dataSource={users || []} loading={!users} scroll={{ x: "max-content" }} pagination={{ pageSize: 20, hideOnSinglePage: true }} />}
    </div>
  );
}

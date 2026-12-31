"use client";
import { ConfigProvider } from "antd";

// The brand blue, which also reads better under white text than antd's own.
const theme = { token: { colorPrimary: "#154fea" } };

export default function AdminLayout({ children }) {
  return <ConfigProvider theme={theme}>{children}</ConfigProvider>;
}

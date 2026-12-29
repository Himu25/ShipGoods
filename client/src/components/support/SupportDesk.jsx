"use client";

import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import moment from "moment";
import { Alert, Button, Empty, Spin, Tabs, Tag } from "antd";
import toast from "react-hot-toast";
import { useSelector } from "react-redux";

const api = process.env.NEXT_PUBLIC_API_BASE_URL + "/api/admin/support/";
const words = (value) => String(value || "").replaceAll("_", " ");
const when = (date) => moment(date).format("D MMM, h:mm a");

function Callbacks({ items, onResolve }) {
  if (!items.length) return <Empty description="No callback requests" />;
  return items.map((item) => (
    <article key={item._id} className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="min-w-0">
        <p className="font-semibold text-slate-900">
          {item.userId?.name || "Unknown caller"} · <a className="text-blue-700" href={"tel:" + item.phone}>{item.phone}</a>
        </p>
        <p className="mt-1 text-sm text-slate-700">{item.reason}</p>
        <p className="mt-1 text-xs text-slate-500">{when(item.createdAt)}</p>
      </div>
      {item.status === "open" ? <Button onClick={() => onResolve(item._id)}>Mark done</Button> : <Tag color="green">Done</Tag>}
    </article>
  ));
}

function Calls({ items }) {
  if (!items.length) return <Empty description="No calls yet" />;
  return items.map((call) => {
    const failed = call.checks.filter((check) => !check.pass);
    return (
      <details key={call._id} className="mb-3 rounded-xl border border-slate-200 bg-white p-4">
        <summary className="cursor-pointer text-slate-900">
          <span className="font-semibold">{call.userId?.name || call.phone || "Hidden number"}</span>
          <span className="text-sm text-slate-500"> · {when(call.createdAt)}{call.durationSeconds ? ` · ${Math.round(call.durationSeconds)} s` : ""} </span>
          {call.blocked && <Tag>Turned away: {words(call.blocked)}</Tag>}
          {call.flagged && <Tag color="red">Needs review</Tag>}
          {call.outcome && <Tag color="blue">{words(call.outcome)}</Tag>}
        </summary>
        {call.summary && <p className="mt-3 text-sm text-slate-700">{call.summary}</p>}
        {failed.map((check) => (
          <p key={check.name} className="mt-2 text-sm text-red-700">{words(check.name)}: {check.detail}</p>
        ))}
        {call.toolCalls.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            Actions: {call.toolCalls.map((t) => `${words(t.name)}${t.ok ? "" : ` (${words(t.code)})`}`).join(", ")}
          </p>
        )}
        <div className="mt-3 space-y-1 text-sm">
          {call.transcript.map((turn, i) => (
            <p key={i}><b>{turn.role === "assistant" ? "Agent" : "Customer"}:</b> {turn.text}</p>
          ))}
        </div>
      </details>
    );
  });
}

export default function SupportDesk() {
  const { token } = useSelector((state) => state.auth);
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const config = { headers: { Authorization: `Bearer ${token}` }, timeout: 12000 };
    setError(false);
    try {
      const [callbacks, calls] = await Promise.all([axios.get(api + "callbacks", config), axios.get(api + "calls", config)]);
      setData({ callbacks: callbacks.data.callbacks, calls: calls.data.calls });
    } catch {
      setError(true);
    }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  async function resolve(id) {
    try {
      await axios.post(api + `callbacks/${id}/resolve`, {}, { headers: { Authorization: `Bearer ${token}` } });
      load();
    } catch {
      toast.error("Couldn’t update the callback. Please try again.");
    }
  }

  const open = data?.callbacks.filter((item) => item.status === "open").length;
  const flagged = data?.calls.filter((call) => call.flagged).length;
  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <h1 className="mb-4 text-2xl font-bold text-slate-900">Support</h1>
      {error && <Alert className="mb-4" type="error" message="Couldn’t load support data." action={<Button size="small" onClick={load}>Retry</Button>} />}
      {!data && !error && <div className="p-12 text-center"><Spin /></div>}
      {data && (
        <Tabs items={[
          { key: "callbacks", label: `Callbacks (${open})`, children: <Callbacks items={data.callbacks} onResolve={resolve} /> },
          { key: "calls", label: flagged ? `Calls (${flagged} to review)` : "Calls", children: <Calls items={data.calls} /> },
        ]} />
      )}
    </div>
  );
}

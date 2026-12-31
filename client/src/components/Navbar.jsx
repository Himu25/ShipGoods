"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { FiBarChart2, FiCalendar, FiChevronDown, FiGrid, FiList, FiLogOut, FiPackage, FiPhone, FiTruck, FiUsers } from "react-icons/fi";
import { loadUserFromCookies, logout } from "@/store/authSlice";
import ShipGoodsLogo from "./ShipGoodsLogo";
import s from "./Navbar.module.css";

const links = {
  user: [["/", "Book delivery", FiPackage], ["/user/bookings", "My bookings", FiList]],
  driver: [["/driver/jobs", "Jobs", FiGrid], ["/driver/scheduled-bookings", "Scheduled", FiCalendar]],
  admin: [["/admin/fleet", "Fleet", FiTruck], ["/admin/analytics", "Analytics", FiBarChart2], ["/admin/support", "Support", FiPhone], ["/admin/users", "Users", FiUsers]],
};

export default function Navbar() {
  const dispatch = useDispatch();
  const { isLoggedIn, role, name } = useSelector((state) => state.auth);
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const account = useRef(null);
  const trigger = useRef(null);

  useEffect(() => { dispatch(loadUserFromCookies()); }, [dispatch]);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!account.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (path === "/login") return null;
  const items = links[role] || [];
  const words = name?.trim().split(/\s+/) || ["User"];
  const initials = words.map(word => word[0]).join("").slice(0, 2).toUpperCase();
  const navigation = items.map(([href, label, Icon]) => (
    <Link key={href} href={href} onClick={() => setOpen(false)}
      aria-current={path === href || path.startsWith(href + "/") ? "page" : undefined}>
      <Icon aria-hidden size={18} /> {label}
    </Link>
  ));

  return (
    <header className={s.bar}>
      <Link className={s.brand} href={items[0]?.[0] || "/login"}><ShipGoodsLogo /></Link>
      {isLoggedIn ? (
        <>
          <nav aria-label="Main" className={s.links}>{navigation}</nav>
          <div ref={account} className={s.account}>
            <button ref={trigger} type="button" className={s.profile} aria-expanded={open}
              aria-controls={open ? "account-navigation" : undefined}
              aria-label="Account and navigation" onClick={() => setOpen(!open)}>
              <span className={s.avatar}>{initials}</span>
              <span className={s.name}>{words[0]}</span>
              <FiChevronDown size={16} />
            </button>
            {open && (
              <div className={s.dropdown} id="account-navigation">
                <strong>{name}</strong>
                <nav aria-label="Account navigation">{navigation}</nav>
                <button type="button" onClick={() => {
                  setOpen(false);
                  dispatch(logout());
                  router.replace("/login");
                }}><FiLogOut size={17} /> Log out</button>
              </div>
            )}
          </div>
        </>
      ) : <Link href="/login" className={s.login}>Log in</Link>}
    </header>
  );
}

"use client";
import React, { useState, useTransition } from "react";
import { FiArrowRight, FiEye, FiEyeOff, FiLock, FiMail, FiSmartphone, FiUser } from "react-icons/fi";
import ShipGoodsLogo from "./ShipGoodsLogo";
import styles from "./AuthForm.module.css";
import { useRouter } from "next/navigation";
import { useDispatch } from "react-redux";
import { loginSuccess } from "@/store/authSlice";

const emptyForm = { name: "", email: "", phone: "", password: "" };

function Field({ label, icon: Icon, hint, invalid, children, ...input }) {
  return (
    <div className={styles.field}>
      <label htmlFor={input.name}>
        {label} {!input.required && <span>(optional)</span>}
      </label>
      <div className={styles.control} data-invalid={invalid}>
        <Icon aria-hidden="true" size={19} />
        <input
          {...input}
          id={input.name}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? "auth-feedback" : hint ? `${input.name}-hint` : undefined}
        />
        {children}
      </div>
      {hint && <p id={`${input.name}-hint`}>{hint}</p>}
    </div>
  );
}

const AuthForm = () => {
  const [isLogin, setIsLogin] = useState(true);
  const router = useRouter();
  const dispatch = useDispatch();
  const [formData, setFormData] = useState(emptyForm);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [navigating, startTransition] = useTransition();
  const loading = submitting || navigating;
  const [error, setError] = useState(null);
  const [signupSuccess, setSignupSuccess] = useState(false);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prevData) => ({ ...prevData, [name]: value }));
    if (!error?.field || error.field === name) setError(null);
    setSignupSuccess(false);
  };

  const switchForm = (login) => {
    setIsLogin(login);
    setShowPassword(false);
    setFormData({ ...emptyForm, phone: formData.phone.trim() });
    setError(null);
    setSignupSuccess(false);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setSubmitting(true);
    setError(null);
    setSignupSuccess(false);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const { name, phone, email, password } = formData;
      const requestData = isLogin
        ? { phone: phone.trim(), password }
        : { name: name.trim(), phone: phone.trim(), email: email.trim() || undefined, password };

      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_BASE_URL}/api/auth/${isLogin ? "login" : "signup"}`,
        {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestData),
        }
      );

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setError({
          field: data?.field,
          message: response.status === 429
            ? "Too many attempts. Try again later."
            : data?.message || "Something went wrong. Try again.",
        });
        return;
      }
      if (!data || (isLogin && !data.token)) {
        setError({ message: "Unexpected response. Please retry." });
        return;
      }

      if (isLogin) {
        dispatch(loginSuccess(data));
        const destination = data.role === "admin" ? "/admin/fleet" : data.role === "driver" ? "/driver/jobs" : "/";
        startTransition(() => router.push(destination, { scroll: false }));
      } else {
        switchForm(true);
        setSignupSuccess(true);
      }
    } catch {
      setError({
        message: controller.signal.aborted ? "Request timed out. Please retry." : "Connection failed. Please try again.",
      });
    } finally {
      clearTimeout(timeout);
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.page} data-mode={isLogin ? "login" : "signup"}>
      <aside className={styles.scene} aria-hidden="true">
        <div className={styles.sceneCopy}>
          <p className={styles.kicker}>On-demand delivery</p>
          <p className={styles.headline}>
            From pickup<br />to <span>doorstep</span><b>.</b>
          </p>
        </div>
        <svg className={styles.route} viewBox="0 0 260 200" fill="none" focusable="false">
          <path d="M22 175C50 106 163 188 165 127S80 94 115 55C131 37 172 32 208 62"
            stroke="currentColor" strokeWidth="2.6" strokeDasharray="6 8" strokeLinecap="round" />
          <circle cx="22" cy="175" r="21" fill="white" fillOpacity=".2" />
          <circle cx="22" cy="175" r="10" fill="#1550e8" stroke="white" strokeWidth="4" />
          <ellipse cx="208" cy="66" rx="24" ry="6" fill="#082550" fillOpacity=".22" />
          <path d="M208 65C202 58 183 39 183 26a25 25 0 1 1 50 0c0 13-19 32-25 39Z"
            fill="#ff7621" stroke="white" strokeWidth="3" />
          <circle cx="208" cy="26" r="9" fill="white" />
        </svg>
      </aside>

      <section className={styles.panel} aria-labelledby="auth-title">
        <div className={styles.content}>
          <div className={styles.brand}><ShipGoodsLogo /></div>
          <h1 id="auth-title">{isLogin ? "Welcome back" : "Create your account"}</h1>
          <div className={styles.feedback} id="auth-feedback">
            <p className={styles.subtitle} aria-hidden={Boolean(error || signupSuccess)}>
              {isLogin ? "Log in to book and track deliveries." : "We’ll use your number for pickup calls."}
            </p>
            {error && <p role="alert" className={styles.error}>{error.message}</p>}
            {signupSuccess && (
              <p role="status" className={styles.success}>Account created. Log in to continue.</p>
            )}
          </div>

          <form onSubmit={handleSubmit} className={styles.form} aria-busy={loading}>
            {!isLogin && (
              <Field
                label="Full name"
                icon={FiUser}
                name="name"
                type="text"
                placeholder="Enter your name"
                autoComplete="name"
                value={formData.name}
                invalid={error?.field === "name"}
                readOnly={loading}
                onChange={handleChange}
                required
              />
            )}
            <Field
              label="Phone number"
              icon={FiSmartphone}
              name="phone"
              type="tel"
              placeholder="98765 43210"
              hint={isLogin ? "10 digits in India, or add a country code." : undefined}
              autoComplete={isLogin ? "username" : "tel"}
              value={formData.phone}
              invalid={error?.field === "phone"}
              readOnly={loading}
              onChange={handleChange}
              required
            />
            {!isLogin && (
              <Field
                label="Email"
                icon={FiMail}
                name="email"
                type="email"
                placeholder="you@example.com"
                autoComplete="email"
                value={formData.email}
                invalid={error?.field === "email"}
                readOnly={loading}
                onChange={handleChange}
              />
            )}
            <Field
              label="Password"
              icon={FiLock}
              name="password"
              type={showPassword ? "text" : "password"}
              placeholder={isLogin ? "Enter your password" : "At least 6 characters"}
              autoComplete={isLogin ? "current-password" : "new-password"}
              value={formData.password}
              invalid={error?.field === "password"}
              readOnly={loading}
              onChange={handleChange}
              minLength={isLogin ? undefined : 6}
              required
            >
              <button
                type="button"
                className={styles.reveal}
                disabled={loading}
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? <FiEyeOff aria-hidden="true" /> : <FiEye aria-hidden="true" />}
              </button>
            </Field>

            <button className={styles.submit} type="submit" disabled={loading} aria-busy={loading}>
              {loading && <span className={styles.spinner} aria-hidden="true" />}
              <span aria-live="polite">
                {loading
                  ? (isLogin ? "Logging in…" : "Creating account…")
                  : (isLogin ? "Log in" : "Create account")}
              </span>
              {!loading && <FiArrowRight size={20} aria-hidden="true" />}
            </button>
          </form>

          <p className={styles.switch}>
            {isLogin ? "New to ShipGoods?" : "Already have an account?"}{" "}
            <button type="button" disabled={loading} onClick={() => switchForm(!isLogin)}>
              {isLogin ? "Create account" : "Log in"}
            </button>
          </p>
        </div>
      </section>
    </div>
  );
};

export default AuthForm;

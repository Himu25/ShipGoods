import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";
import Driver from "../models/Driver.js";
import { optionalEmail, loginPhone } from "../services/accountContact.js";

function duplicateLogin(res, error) {
  if (error.keyPattern?.email) {
    return res.status(409).json({ field: "email", message: "Email in use. Change it or leave it blank." });
  }
  if (error.keyPattern?.phone) {
    return res.status(409).json({ field: "phone", message: "Phone number already registered." });
  }
  return res.status(409).json({ message: "Phone number or email already in use." });
}

function toUserResponse(user) {
  const response = {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone,
  };
  if (user.driverId) {
    response.driverInfo = user.driverId;
  }
  return response;
}

/** Only the account itself or an admin may read/update a user. */
function canAccessUser(req, id) {
  return req.user.role === "admin" || String(req.user.id) === String(id);
}

export const signup = async (req, res) => {
  const { name, password } = req.body;
  const phone = loginPhone(req.body.phone);
  const email = optionalEmail(req.body.email);

  if (typeof name !== "string" || !name.trim()) {
    return res.status(400).json({ field: "name", message: "Enter your full name." });
  }
  if (!phone) {
    return res.status(400).json({ field: "phone", message: "Enter a valid phone number." });
  }
  if (email === null) {
    return res.status(400).json({ field: "email", message: "Enter a valid email or leave it blank." });
  }
  if (typeof password !== "string" || password.length < 6) {
    return res.status(400).json({ field: "password", message: "Use at least 6 characters." });
  }

  try {
    // Public signup always creates a customer. Drivers are created by an
    // admin (/admin/add-drivers); admins are seeded.
    await User.create({ name, email, password, role: "user", phone, phoneLogin: true });

    res.status(201).json({
      message: "User created successfully",
    });
  } catch (error) {
    if (error.code === 11000) return duplicateLogin(res, error);
    console.error("Signup error:", error.message);
    res.status(500).json({ message: "Server error" });
  }
};

export const login = async (req, res) => {
  const { password } = req.body;
  const phone = loginPhone(req.body.phone);
  if (!phone) {
    return res.status(400).json({ field: "phone", message: "Enter a valid phone number." });
  }
  if (typeof password !== "string" || !password) {
    return res.status(400).json({ field: "password", message: "Enter your password." });
  }

  try {
    const user = await User.findOne({ phone, phoneLogin: true });
    if (!user || !(await user.matchPassword(password))) {
      return res.status(401).json({ message: "Incorrect phone number or password." });
    }

    const token = jwt.sign(
      {
        id: user._id,
        role: user.role,
        ...(user.driverId ? { driverId: user.driverId } : {}),
      },
      process.env.JWT_SECRET,
      {
        expiresIn: "14h",
      }
    );
    // A failed timestamp must not stop anyone from logging in.
    await User.updateOne({ _id: user._id }, { lastLoginAt: new Date() })
      .catch((error) => console.error("Last login not saved:", error.message));

    res.status(200).json({
      message: "Login successful",
      token,
      id: user.role === "driver" ? user.driverId : user._id,
      name: user.name,
      role: user.role,
    });
  } catch (error) {
    console.error("Login error:", error.message);
    res.status(500).json({ message: "Server error" });
  }
};

export const authMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).populate("driverId");
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    res.status(200).json(toUserResponse(user));
  } catch (error) {
    console.error("authMe error:", error.message);
    res.status(500).json({ message: "Server error" });
  }
};

export const getUserById = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid user id" });
  }
  if (!canAccessUser(req, id)) {
    return res.sendStatus(403);
  }

  try {
    const user = await User.findById(id).populate("driverId");
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    res.status(200).json(toUserResponse(user));
  } catch (error) {
    console.error("getUserById error:", error.message);
    res.status(500).json({ message: "Server error" });
  }
};

export const updateUser = async (req, res) => {
  const { id } = req.params;
  const { name, password, role, licenseNumber } = req.body;
  const email = optionalEmail(req.body.email);
  const phone = loginPhone(req.body.phone);
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid user id" });
  }
  if (!canAccessUser(req, id)) {
    return res.sendStatus(403);
  }
  if (role && req.user.role !== "admin") {
    return res.status(403).json({ message: "Only an admin can change roles" });
  }
  if (email === null) {
    return res.status(400).json({ message: "Invalid email" });
  }
  if (req.body.phone != null && !phone) {
    return res.status(400).json({ message: "Enter a valid phone number." });
  }
  if (password && (typeof password !== "string" || password.length < 6)) {
    return res.status(400).json({ message: "Password must be at least 6 characters" });
  }

  try {
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (email) user.email = email;
    if (phone) {
      user.phone = phone;
      user.phoneLogin = true;
    }
    user.name = name || user.name;
    user.role = role || user.role;
    // Plain text here; the pre("save") hook hashes it exactly once.
    if (password) user.password = password;

    if (user.role === "driver") {
      const driver = await Driver.findById(user.driverId);
      if (driver) {
        driver.licenseNumber = licenseNumber || driver.licenseNumber;
        driver.name = user.name;
        await driver.save();
      }
    }

    await user.save();
    res.status(200).json(toUserResponse(user));
  } catch (error) {
    if (error.code === 11000) return duplicateLogin(res, error);
    console.error("updateUser error:", error.message);
    res.status(500).json({ message: "Server error" });
  }
};

// Run from server/ with database access. No email authentication endpoint.
import "dotenv/config";
import mongoose from "mongoose";
import { createInterface } from "node:readline/promises";
import User, { ensureLoginIndexes } from "../src/models/User.js";
import { loginPhone } from "../src/services/accountContact.js";
import { seedPhone } from "./seedPhone.js";

async function link(account, phone) {
  const result = await User.updateOne(
    { _id: account._id, phoneLogin: { $ne: true } },
    { $set: { phone, phoneLogin: true } },
    { runValidators: true }
  );
  if (!result.modifiedCount) throw new Error("Account already linked or unavailable.");
}

async function run() {
  await mongoose.connect(process.env.MONGO_URI);
  await ensureLoginIndexes();
  const unlinked = { phoneLogin: { $ne: true } };
  if (process.argv[2] === "--seed") {
    const accounts = await User.find({
      ...unlinked, role: { $in: ["driver", "admin"] }, phone: null,
      email: /@(cab)?seed\.shipgoods\.local$/,
    }).select("email role");
    for (const account of accounts) {
      const phone = seedPhone(account.email);
      if (!phone || (account.role === "admin") !== account.email.startsWith("admin@")) continue;
      await link(account, phone);
      console.log("Linked demo", account.role, phone);
    }
    return;
  }

  const accounts = await User.find({
    ...unlinked, email: { $not: /@(demo|voice-test)\.shipgoods\.local$/ },
  }).select("name role email").sort({ role: -1, name: 1 });
  if (!accounts.length) return console.log("No accounts need a phone number.");
  accounts.forEach((account, i) => console.log(i + 1, account.role, account.name, account.email));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const account = accounts[Number(await rl.question("Account number from the list? ")) - 1];
    if (!account) throw new Error("Invalid account selection.");
    const phone = loginPhone(await rl.question("Phone number for login and pickup calls? "));
    if (!phone) throw new Error("Invalid phone number.");
    if (await rl.question(`Link ${phone} to ${account.name}? Type yes to confirm. `) !== "yes") return;
    await link(account, phone);
    console.log("Phone linked. Use the existing password to sign in.");
  } finally {
    rl.close();
  }
}

try {
  await run();
} catch (error) {
  console.error(error.code === 11000 ? "Phone already in use." : error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}

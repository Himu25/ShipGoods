import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  email: {
    type: String,
    required: function () {
      return !this.phoneLogin;
    },
    lowercase: true,
    trim: true,
  },
  // E.164 (+91XXXXXXXXXX). Used for the pre-pickup Sarvam call;
  // VOICE_TEST_NUMBER overrides it while testing.
  phone: {
    type: String,
    trim: true,
    required: function () {
      return this.phoneLogin;
    },
  },
  // Old pickup contacts and voice-test fixtures are not login credentials.
  phoneLogin: { type: Boolean, default: false },
  password: {
    type: String,
    required: true,
    minlength: 6,
  },
  role: {
    type: String,
    enum: ["user", "admin", "driver"],
    default: "user",
  },
  driverId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Driver",
    required: function () {
      return this.role === "driver";
    },
  },
});

userSchema.index({ email: 1 }, {
  name: "unique_login_email",
  unique: true,
  partialFilterExpression: { email: { $type: "string" } },
});
userSchema.index({ phone: 1 }, {
  name: "unique_login_phone",
  unique: true,
  partialFilterExpression: { phoneLogin: true },
});

userSchema.pre("save", async function (next) {
  if (!this.isModified("password")) {
    return next();
  }

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

userSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

const User = mongoose.model("User", userSchema);

// Build the replacement first so email uniqueness is enforced throughout
// the upgrade. Only remove the original single-field, non-partial index.
export async function ensureLoginIndexes() {
  await User.init();
  const indexes = await User.listIndexes();
  const legacy = indexes.find(index => index.name === "email_1");
  if (legacy?.unique && legacy.key.email === 1 && !legacy.partialFilterExpression &&
      indexes.some(index => index.name === "unique_login_email" && index.unique)) {
    try {
      await User.collection.dropIndex(legacy.name);
    } catch (error) {
      if (error.codeName !== "IndexNotFound") throw error; // Another API replica migrated it.
    }
  }
}

export default User;

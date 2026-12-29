// Reserved fictional 202-555-01xx numbers, for generated fleet accounts only.
export function seedPhone(email) {
  if (email === "admin@seed.shipgoods.local") return "+12025550100";
  const driver = /^driver([1-9]|10|11)@seed\.shipgoods\.local$/.exec(email);
  if (driver) return "+120255501" + driver[1].padStart(2, "0");
  const cab = /^cabdriver([1-5])@cabseed\.shipgoods\.local$/.exec(email);
  if (cab) return "+1202555012" + cab[1];
  return null;
}

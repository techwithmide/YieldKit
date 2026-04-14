import { LifiClient } from "../lifi.client";

export {};

const lifi = new LifiClient();
(async () => {
    console.log("=== getSingleVaultDetails ===");
try {
  const details = await lifi.getSingleVaultDetails(
    "base",
    "0x1d3b1cd0a0f242d598834b3f2d126dc6bd774657"
  );
  console.log("Success:", JSON.stringify(details, null, 2));
} catch (err: any) {
  console.log("Error:", err?.response?.status, err?.response?.data ?? err?.message);
}
})();
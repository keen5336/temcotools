import { DEFAULT_RELAY_PROGRAM, type RelayDefinition } from "./model";

// The local Paycom connector has no remote operations and no Paycom identity
// request. It isn't an editable API relay or a manifest source.
export const paycomRecorder: RelayDefinition = {
  id: "paycom",
  name: "Paycom · Attendance and absences",
  revision: 1,
  enabled: true,
  origins: ["https://www.paycomonline.net"],
  pathPrefix: "/v4/cl/web.php",
  identityPath: "",
  subjectPath: "",
  operations: {},
  program: DEFAULT_RELAY_PROGRAM,
};

export function withPaycom(sites: RelayDefinition[], allowed: boolean) {
  return allowed && !process.env.TEMCO_DEV_MODE ? [...sites, paycomRecorder] : sites;
}

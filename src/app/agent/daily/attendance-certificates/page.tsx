import { notFound } from "next/navigation";
import { requireLilOwner } from "@/app/agent/api/support/_utils";
import AttendanceCertificatesWorkspace from "./AttendanceCertificatesWorkspace";
export const dynamic = "force-dynamic";
export default async function StudioAttendanceCertificatesPage() {
  if (process.env.SELEN_ATTENDANCE_CERTIFICATE_STAGE_ENABLED !== "true") notFound();
  if (!(await requireLilOwner()).ok) notFound();
  return <AttendanceCertificatesWorkspace />;
}

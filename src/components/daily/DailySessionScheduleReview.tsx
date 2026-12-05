import { reviewDailySessionSchedule } from "@/lib/daily/sessionScheduleReview";

function hours(value: number) {
  const minutes = Math.round(value / 60);
  const remainder = minutes % 60;
  return `${Math.floor(minutes / 60)} h${remainder ? ` ${String(remainder).padStart(2, "0")}` : ""}`;
}

export default function DailySessionScheduleReview(input: Parameters<typeof reviewDailySessionSchedule>[0] & { unavailable?: boolean }) {
  const review = reviewDailySessionSchedule(input);
  if (!input.unavailable && review.status === "ok") return null;
  return (
    <aside aria-label="Contrôle des horaires" style={{ border: "1px solid var(--selen-border)", borderRadius: 12, padding: 14, marginBottom: 16 }}>
      <strong>Horaires à vérifier</strong>
      {input.unavailable ? <p>Le contrôle des horaires est momentanément indisponible.</p> : <>
        {review.status === "missing" ? <p>Aucun créneau n’est renseigné.</p> : null}
        {review.status === "invalid" ? <p>Un créneau est invalide, hors des dates de la session ou chevauche un autre créneau. Aucun total fiable ne peut être calculé.</p> : null}
        {review.expectedSeconds === null ? <p>La durée du programme n’est pas renseignée.</p> : null}
        {review.mismatch ? <p>Les créneaux totalisent {hours(review.scheduledSeconds!)} et le programme prévoit {hours(review.expectedSeconds!)}. Vérifie les heures de début, de fin et de pause avant de préparer les documents.</p> : null}
        {review.continuousDays.length ? <p>Pas de pause distincte entre le matin et l’après-midi le {review.continuousDays.map((date) => date.split("-").reverse().join("/")).join(", le ")}. Vérifie le découpage en demi-journées sans modifier les horaires convenus.</p> : null}
      </>}
    </aside>
  );
}

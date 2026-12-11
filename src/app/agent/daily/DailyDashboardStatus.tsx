import Link from "next/link";

function DailyQuickLinks() {
  return (
    <nav aria-label="Accès rapides Daily" style={{ display: "flex", flexWrap: "wrap", gap: 16, marginTop: 16 }}>
      <Link href="/agent/daily/planning" prefetch={false}>Ouvrir les sessions</Link>
      <Link href="/agent/daily/organisations" prefetch={false}>Ouvrir les organismes</Link>
      <Link href="/agent/daily/candidatures" prefetch={false}>Ouvrir les candidatures</Link>
    </nav>
  );
}

export function DailyDashboardStatus({ unavailable = false }: { unavailable?: boolean }) {
  return (
    <section className="daily-page" style={{ padding: "clamp(16px, 3vw, 32px)" }} aria-labelledby="daily-dashboard-status">
      <h1 id="daily-dashboard-status">{unavailable ? "Pilotage Daily" : "Selen Daily"}</h1>
      {unavailable
        ? <p role="alert">La liste des tâches et des relances n’a pas pu être chargée. Les accès directs restent disponibles.</p>
        : <p role="status">Chargement des données Daily. Tu peux déjà ouvrir une autre rubrique.</p>}
      <DailyQuickLinks />
    </section>
  );
}

import { projectColor } from '../format';
import type { ProjectSummary } from '../types';

/** "All projects" plus one chip per project; links, so the filter lives in the URL. */
export function ProjectChips({ projects, current, link }: {
  projects: ProjectSummary[]; current?: string | undefined; link: (project?: string) => string;
}) {
  return (
    <nav className="chips" aria-label="Filter by project">
      <a href={link()} className={`chip${current ? '' : ' active'}`} aria-current={current ? undefined : 'true'}>All projects</a>
      {projects.map((p) => (
        <a key={p.slug} href={link(p.slug)} className={`chip${current === p.slug ? ' active' : ''}`} aria-current={current === p.slug ? 'true' : undefined}>
          <span className="project-dot" style={{ background: projectColor(p.slug) }} />{p.name}
        </a>
      ))}
    </nav>
  );
}

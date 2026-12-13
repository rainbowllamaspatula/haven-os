/** The Workshop's Projects, on screen (projectsList.ts has the reading and the order). A row opens in Notion. */
import { useMemo } from 'react';
import { projectMeta, projectPill, sortProjects, type Project } from './projectsList.ts';

export function NotionProjects({ list, failed }: { list: Project[] | null; failed: boolean }) {
  const projects = useMemo(() => sortProjects(list ?? []), [list]);
  return (
    <div className="projects">
      {list === null && !failed ? (
        <div className="projects__state">Loading…</div>
      ) : list === null && failed ? (
        <div className="projects__state">Couldn't load projects</div>
      ) : projects.length === 0 ? (
        <div className="projects__state">No projects yet</div>
      ) : (
        projects.map((p) => {
          const meta = projectMeta(p);
          return (
            <a
              className={`project ${p.status === 'Done' ? 'project--done' : ''}`}
              key={p.id}
              href={p.url}
              target="_blank"
              rel="noreferrer"
            >
              <div className="project__body">
                <div className="project__name">{p.project}</div>
                {meta && <div className="project__meta">{meta}</div>}
              </div>
              <span className={`pill ${projectPill(p.status)}`}>
                {p.status ?? '—'}
              </span>
            </a>
          );
        })
      )}
    </div>
  );
}

/**
 * The Workshop's own tools, in the order their cards sit: the manifest's word on
 * them (shared/rooms.ts) with their code. The blocks built in the Fuse Box join
 * them in App.tsx.
 *
 * Each tool's data is read here, not in the tool, so its card can show it too.
 */
import { isOn } from '../../shared/rooms';
import { OnDemand } from './OnDemand';
import { onDemand } from './loadOnce.ts';
import { NotionFinder } from './NotionFinder';
import { finderCardSub, useNotionRecent } from './notionPages.ts';
import { NotionProjects } from './NotionProjects';
import { projectsCardSub, useNotionProjects } from './projectsList.ts';
import type { WorkshopProps, WorkshopTool } from './workshopTool';
import { birthdaysCardSub, useBirthdays } from './birthdays';

// It comes when it's first opened.
const calendarTool = onDemand(() => import('./WorkshopCalendar').then((m) => m.WorkshopCalendar));
const birthdaysTool = onDemand(() => import('./WorkshopBirthdays').then((m) => m.WorkshopBirthdays));

export function useWorkshopTools({ open, activeTool, next, readiness }: WorkshopProps): WorkshopTool[] {
  const finder = useNotionRecent(open && isOn('notion_finder'));
  const projects = useNotionProjects(open && isOn('projects'));
  const birthdays = useBirthdays(open && isOn('birthdays'));
  const showing = (name: string) => open && activeTool === name;
  // Both read Notion, so there's no card for either until it's connected and mapped.
  const dormant = readiness !== null && !(readiness.notion && readiness.workshop_mappings);

  return [
    isOn('notion_finder') && {
      name: 'Notion',
      icon: 'ti-notebook',
      sub: finderCardSub(finder.list, 'Recent & search'),
      dormant,
      show: () => <NotionFinder key="notion" recent={finder} />,
    },
    isOn('calendar') && {
      name: 'Calendar',
      icon: 'ti-calendar',
      sub: next,
      show: () => (
        <OnDemand key="calendar" name="The calendar" loader={calendarTool}>
          {(WorkshopCalendar) => <WorkshopCalendar />}
        </OnDemand>
      ),
    },
    // The people whose birthdays the house keeps, soonest first. Haven has no
    // calendar sync, so they're here and on the Noticeboard, not the calendar.
    isOn('birthdays') && {
      name: 'Birthdays',
      icon: 'ti-cake',
      sub: birthdaysCardSub(birthdays.data, 'Birthday list'),
      show: () => (
        <OnDemand key="birthdays" name="Birthdays" loader={birthdaysTool}>
          {(WorkshopBirthdays) => <WorkshopBirthdays active={showing('Birthdays')} birthdays={birthdays} />}
        </OnDemand>
      ),
    },
    isOn('projects') && {
      name: 'Projects',
      icon: 'ti-checklist',
      sub: projectsCardSub(projects.list, 'Project tracker'),
      dormant,
      show: () => <NotionProjects key="projects" {...projects} />,
    },
  ].filter((t) => t !== false);
}

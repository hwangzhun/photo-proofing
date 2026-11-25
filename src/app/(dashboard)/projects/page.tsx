import { Projects } from "@/components/projects/projects";
export default async function ProjectPage({ searchParams }: { searchParams: Promise<{ create?: string }> }) {
  return <Projects showCreate={(await searchParams).create === "1"} />;
}

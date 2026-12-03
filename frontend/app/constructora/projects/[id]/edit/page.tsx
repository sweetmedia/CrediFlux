import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { ProjectForm } from '@/components/constructora/ProjectForm';
import { useProject } from '@/hooks/useConstructora';
import { constructoraError } from '@/lib/constructora/errors';
import { useParams, useRouter } from '@/lib/navigation';

function EditProject({ id }: { id: string }) {
  const router = useRouter();
  const { data, isLoading, error } = useProject(id);
  if (isLoading) return <p role="status" aria-busy="true">Cargando…</p>;
  if (error || !data) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{constructoraError(error, 'No se pudo cargar el proyecto.')}</AlertDescription>
      </Alert>
    );
  }
  return (
    <ProjectForm
      project={data}
      onSaved={(project) => {
        toast.success('Proyecto actualizado');
        router.push(`/constructora/projects/${project.id}`);
      }}
    />
  );
}

export default function EditProjectPage() {
  const params = useParams<{ id: string }>();
  return (
    <ConstructoraPage permission="constructora.projects.manage" eyebrow="Constructora" title="Editar proyecto">
      <EditProject id={params.id} />
    </ConstructoraPage>
  );
}

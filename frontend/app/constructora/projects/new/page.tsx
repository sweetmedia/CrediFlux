import { toast } from 'sonner';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { ProjectForm } from '@/components/constructora/ProjectForm';
import Link from '@/lib/navigation/link';
import { useRouter } from '@/lib/navigation';

export default function NewProjectPage() {
  const router = useRouter();
  return (
    <ConstructoraPage
      permission="constructora.projects.manage"
      eyebrow="Constructora — inventario nuevo"
      title="Nuevo proyecto"
      description="Describe el proyecto y su plan de pagos por defecto. Los edificios y las unidades se agregan después, en la ficha del proyecto."
    >
      <Link href="/constructora/projects" className="mb-5 inline-flex text-[13px] text-sage-600 hover:text-forest-900">‹ Proyectos</Link>
      <ProjectForm
        onSaved={(project) => {
          toast.success(project.status === 'planificado' ? 'Borrador guardado' : 'Proyecto creado');
          router.push(`/constructora/projects/${project.id}`);
        }}
      />
    </ConstructoraPage>
  );
}

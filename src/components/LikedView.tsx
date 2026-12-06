import { Heart } from "lucide-react";
import { useLibrary } from "../state/LibraryContext";
import { CollectionView } from "./CollectionView";

export function LikedView() {
  const { library, loading } = useLibrary();
  const liked = library?.liked ?? [];

  return (
    <CollectionView
      kind="Коллекция"
      title="Мне нравится"
      description="Все треки, которым вы поставили сердечко. Один клик — и играет."
      cover={liked[0]?.cover}
      tracks={liked}
      loading={loading && !library}
      icon={<Heart className="h-16 w-16 fill-white/90" />}
    />
  );
}

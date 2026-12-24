"""Private, reproducible renditions of immutable quiz attachments."""

from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from typing import Literal

from PIL import Image, ImageOps

Size = Literal["phone", "screen"]
# Maximum long edge and WebP quality. Bump directory version when changing settings.
SIZES = {"phone": (1080, 80), "screen": (2048, 90)}
_decoder = Lock()


def rendition(original: Path, size: Size) -> Path | None:
    """Publish only complete files. A failed optimisation never replaces the source."""
    folder = original.parent / ".pictures-v1"
    result = folder / f"{original.name}-{size}.webp"
    if result.is_file():
        return result
    with _decoder:
        if result.is_file():
            return result
        tmp = None
        try:
            edge, quality = SIZES[size]
            with Image.open(original, formats=("JPEG", "PNG", "WEBP")) as image:
                if image.width * image.height > 18_000_000 or getattr(image, "is_animated", False):
                    return None
                image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
                ImageOps.exif_transpose(image, in_place=True)
                encoded = BytesIO()
                image.save(encoded, format="WEBP", quality=quality, method=3)
            folder.mkdir(mode=0o700, exist_ok=True)
            with NamedTemporaryFile(dir=folder, delete=False) as out:
                tmp = Path(out.name)
                out.write(encoded.getbuffer())
            tmp.replace(result)
            tmp = None
            return result
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            return None
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)

import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

from docling_service.model_artifacts import MODEL_DIRECTORY_NAME, validated_artifacts_path


class ModelBoundaryTests(unittest.TestCase):
    def test_only_exact_trusted_files_are_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            model = root / MODEL_DIRECTORY_NAME
            model.mkdir()
            target = model / 'model.safetensors'
            content = b'trusted test model'
            target.write_bytes(content)
            manifest = {'model.safetensors': (len(content), sha256(content).hexdigest())}
            with patch('docling_service.model_artifacts.MODEL_FILES', manifest):
                self.assertEqual(validated_artifacts_path(root), root)
                injected = model / 'model.safetensors.index.json'
                injected.write_text('{"weight_map":{"x":"../outside"}}')
                self.assertIsNone(validated_artifacts_path(root))
                injected.unlink()
                target.write_bytes(b'changed test model')
                self.assertIsNone(validated_artifacts_path(root))
                target.unlink()
                outside = root / 'outside'
                outside.write_bytes(content)
                target.symlink_to(outside)
                self.assertIsNone(validated_artifacts_path(root))


if __name__ == '__main__':
    unittest.main()

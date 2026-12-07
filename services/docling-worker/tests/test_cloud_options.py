import unittest

from docling.datamodel.pipeline_options import PictureDescriptionApiOptions
from docling.datamodel.pipeline_options_vlm_model import ApiVlmOptions

from docling_service.cloud import cloud_options


class CloudOptionsTests(unittest.TestCase):
    def test_cloud_uses_docling_builtin_minimax_models_only_after_consent(self):
        env = {
            "MINIMAX_API_KEY": "fixture",
            "MINIMAX_MODEL": "MiniMax-M3",
            "MINIMAX_BASE_URL": "https://api.minimaxi.com/v1",
        }
        self.assertIsNone(cloud_options(env, authorized=False))
        picture, vlm = cloud_options(env, authorized=True)
        self.assertIsInstance(picture, PictureDescriptionApiOptions)
        self.assertIsInstance(vlm, ApiVlmOptions)
        self.assertEqual(str(picture.url), "https://api.minimaxi.com/v1/chat/completions")
        self.assertEqual(picture.params["model"], "MiniMax-M3")
        self.assertEqual(picture.concurrency, 2)
        self.assertFalse(vlm.track_input_prompt)
        self.assertEqual(vlm.response_format.value, "markdown")

    def test_no_key_or_untrusted_endpoint_cannot_send_documents(self):
        self.assertIsNone(cloud_options({}, authorized=True))
        with self.assertRaisesRegex(ValueError, "invalid_docling_cloud_endpoint"):
            cloud_options(
                {"MINIMAX_API_KEY": "fixture", "MINIMAX_BASE_URL": "http://untrusted.invalid"},
                authorized=True,
            )

    def test_learning_converter_never_sends_an_image_without_authorization(self):
        from pathlib import Path

        from docling_service.learning_converter import LearningDoclingConverter

        converter = LearningDoclingConverter(None, {"MINIMAX_API_KEY": "fixture"})
        with self.assertRaisesRegex(ValueError, "vision_consent_required"):
            converter.convert(
                Path("/not-read.png"),
                "image/png",
                authorized=False,
                storage=None,
                prefix="tenant/test/",
            )

    def test_learning_pdf_keeps_picture_pixels_for_selective_recognition(self):
        from pathlib import Path

        from docling.datamodel.base_models import InputFormat

        from docling_service.service import _pdf_converter

        converter = _pdf_converter(Path("/tmp/models"), learning=True)
        self.assertTrue(
            converter.format_to_options[InputFormat.PDF].pipeline_options.generate_picture_images
        )

    def test_minimax_reasoning_is_not_imported_as_document_text(self):
        picture, vlm = cloud_options(
            {"MINIMAX_API_KEY": "fixture", "MINIMAX_MODEL": "MiniMax-M3"}, authorized=True
        )
        for options in [picture, vlm]:
            self.assertIs(options.params.get("reasoning_split"), True)
            self.assertEqual(options.params.get("thinking"), {"type": "disabled"})

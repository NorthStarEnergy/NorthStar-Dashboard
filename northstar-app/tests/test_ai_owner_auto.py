import json
import unittest
from io import BytesIO
from unittest.mock import patch

import northstar_ai as ai


class OwnerAutoTests(unittest.TestCase):
    def query(self, question, outputs, **kwargs):
        requests = []
        def send(request, **options):
            requests.append(json.loads(request.data))
            return BytesIO(json.dumps({"output": outputs.pop(0)}).encode())
        context = {"records": [], "citations": [], "scope": "general", "sourceMode": "internal"}
        with patch.object(ai, "_build_context", return_value=context), patch.object(ai, "engine_name", return_value="openai"), \
             patch.object(ai, "_openai_api_key", return_value="test"), patch.object(ai.urllib.request, "urlopen", side_effect=send):
            result = ai.query(question, persist=False, **kwargs)
        return requests, result

    completed = [{"type": "message", "content": [{"type": "output_text", "text": "Completed."}]}]

    def test_plain_code_question_exposes_edit_tools_in_auto(self):
        calls, result = self.query("Can you read my code?", [self.completed], source_access=True)
        self.assertIn("propose_edit", [t.get("name") for t in calls[0]["tools"]])
        self.assertEqual(result["researchMode"], "repository")

    def test_contextual_followup_can_switch_to_source(self):
        switch = [{"type": "function_call", "name": "inspect_dashboard_checkout", "arguments": "{}", "call_id": "1"}]
        calls, result = self.query("Fix it please", [switch, self.completed], source_access=True,
                                   conversation_history=[{"role": "user", "content": "The menu icon flickers."}])
        self.assertIn("The menu icon flickers.", calls[0]["input"])
        self.assertIn("propose_edit", [t.get("name") for t in calls[1]["tools"]])
        self.assertEqual(result["researchMode"], "repository")

    def test_operational_answer_stays_operational(self):
        calls, result = self.query("Any new outages today?", [self.completed], source_access=True)
        self.assertEqual(len(calls), 1)
        self.assertNotEqual(result["researchMode"], "repository")

    def test_nonowner_never_receives_repository_tools(self):
        calls, result = self.query("Read my code", [self.completed], source_access=False)
        self.assertNotIn("inspect_dashboard_checkout", [t.get("name") for t in calls[0].get("tools", [])])
        self.assertNotEqual(result["researchMode"], "repository")

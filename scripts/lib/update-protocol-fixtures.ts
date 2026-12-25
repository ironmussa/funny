import { fromJson, toBinary } from '@bufbuild/protobuf';
import type { GenMessage, Message } from '@bufbuild/protobuf/codegenv2';

interface MessageSchemas {
  readonly [messageType: string]: GenMessage<Message>;
}

interface GoldenFixture {
  name: string;
  messageType: string;
  protoJson: unknown;
  wireHex: string;
}

export async function updateProtocolFixtures(
  fixturePath: URL,
  schemas: MessageSchemas,
): Promise<void> {
  const fixtures: GoldenFixture[] = await Bun.file(fixturePath).json();
  for (const fixture of fixtures) {
    const schema = schemas[fixture.messageType];
    if (!schema) throw new Error(`No schema registered for ${fixture.messageType}`);
    fixture.wireHex = Buffer.from(toBinary(schema, fromJson(schema, fixture.protoJson))).toString(
      'hex',
    );
  }
  await Bun.write(fixturePath, `${JSON.stringify(fixtures, null, 2)}\n`);
}

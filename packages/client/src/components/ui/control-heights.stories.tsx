import type { Meta, StoryObj } from '@storybook/react-vite';
import { ArrowLeft, ArrowRight, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchBar } from '@/components/ui/search-bar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/** The two heights of a control and where each goes (packages/client/CLAUDE.md, "Control heights"). */
const meta = { title: 'UI/Control heights' } satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Example({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-foreground text-sm font-medium">{title}</h3>
      <div className="border-border flex items-center gap-2 rounded-lg border p-3">{children}</div>
    </section>
  );
}

function ModelSelect({ size }: { size?: 'xs' }) {
  return (
    <Select defaultValue="opus">
      <SelectTrigger size={size} className="w-32" data-testid="control-heights-select">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="opus">Opus</SelectItem>
        <SelectItem value="sonnet">Sonnet</SelectItem>
      </SelectContent>
    </Select>
  );
}

function PeriodToggle({ size, segmented }: { size?: 'xs'; segmented?: boolean }) {
  return (
    <ToggleGroup size={size} segmented={segmented} variant="outline" defaultValue={['7']}>
      <ToggleGroupItem value="7">7d</ToggleGroupItem>
      <ToggleGroupItem value="30">30d</ToggleGroupItem>
    </ToggleGroup>
  );
}

function ModeTabs({ size }: { size?: 'sm' }) {
  return (
    <Tabs defaultValue="write">
      <TabsList size={size}>
        <TabsTrigger size={size} value="write">
          Write
        </TabsTrigger>
        <TabsTrigger size={size} value="preview">
          Preview
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export const Where: Story = {
  render: () => (
    <div className="max-w-3xl space-y-6 p-4">
      <Example title="Form, settings page, dialog: 32px, the default">
        <Input placeholder="Name" className="flex-1" data-testid="control-heights-form" />
        <ModelSelect />
        <PeriodToggle />
        <ModeTabs />
        <Button size="sm">Save</Button>
      </Example>
      <Example title='Toolbar with a value (the browser URL): 28px, size="xs"'>
        {[ArrowLeft, ArrowRight, RotateCw].map((Icon, index) => (
          <Button key={index} variant="muted" size="icon-xs">
            <Icon className="icon-base" />
          </Button>
        ))}
        <Input
          size="xs"
          defaultValue="http://localhost:5173"
          className="flex-1"
          data-testid="control-heights-url"
        />
        <Button size="xs">Go</Button>
      </Example>
      <Example title='Toolbar search: 28px, variant="outline"'>
        <SearchBar
          query=""
          onQueryChange={() => {}}
          totalMatches={0}
          resultLabel=""
          autoFocus={false}
          variant="outline"
          className="flex-1"
        />
        <ModelSelect size="xs" />
        <PeriodToggle size="xs" />
        <PeriodToggle size="xs" segmented />
        <ModeTabs size="sm" />
      </Example>
    </div>
  ),
};

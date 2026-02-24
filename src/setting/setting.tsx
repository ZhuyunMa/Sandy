/** @jsx jsx */
import { React, jsx, Immutable, type IMUseDataSource } from 'jimu-core'
import { AllWidgetSettingProps } from 'jimu-for-builder'
import {
  MapWidgetSelector,
  SettingSection,
  SettingRow
} from 'jimu-ui/advanced/setting-components'
import { Select } from 'jimu-ui'
import { DataSourceSelector } from 'jimu-ui/advanced/data-source-selector'

// Config 只是描述结构，运行时一般是 Immutable 对象
interface Config {
  category?: string
}

export default class Setting extends React.PureComponent<
  AllWidgetSettingProps<Config>,
  {}
> {
  // 选中地图后的回调：把 map widget id 写进 useMapWidgetIds
  onMapWidgetSelected = (useMapWidgetIds: string[]) => {
    this.props.onSettingChange({
      id: this.props.id,
      useMapWidgetIds,
      // 保留原来的 config，避免被重置
      config: this.props.config,
      // ✅ 保留 data source 选择（很重要）
      useDataSources: this.props.useDataSources
    })
  }

  // 选中类别后的回调：把 category 写进 config
  onCategoryChange = (evt: React.ChangeEvent<HTMLSelectElement>) => {
    const raw = evt.target.value

    // 强制标准化成 "SCTG01" 这种格式
    const value = raw.startsWith('SCTG') ? raw : `SCTG${raw.padStart(2, '0')}`

    const oldConfig: any = this.props.config

    // Experience Builder 里的 config 通常是 Immutable 对象，需要用 set 来改
    const newConfig =
      oldConfig && typeof oldConfig.set === 'function'
        ? oldConfig.set('category', value)
        : { ...(oldConfig || {}), category: value }

    this.props.onSettingChange({
      id: this.props.id,
      useMapWidgetIds: this.props.useMapWidgetIds,
      config: newConfig,
      // ✅ 保留 data source
      useDataSources: this.props.useDataSources
    })
  }

  // ✅ 新增：选 county layer（DataSource）
  onDataSourceChange = (useDataSources: IMUseDataSource[]) => {
    this.props.onSettingChange({
      id: this.props.id,
      useMapWidgetIds: this.props.useMapWidgetIds,
      config: this.props.config,
      useDataSources
    })
  }

  render() {
    const rawConfig: any = this.props.config

    // 从 config 里取当前类别；如果还没设，就用 "SCTG01" 当默认
    const category: string =
      rawConfig && typeof rawConfig.get === 'function'
        ? rawConfig.get('category') || 'SCTG01'
        : rawConfig?.category || 'SCTG01'

    return (
      <div className="animated-flows-setting p-2">
        {/* 选择地图 */}
        <SettingSection title="Select map">
          <SettingRow>
            <MapWidgetSelector
              useMapWidgetIds={this.props.useMapWidgetIds}
              onSelect={this.onMapWidgetSelected}
            />
          </SettingRow>
        </SettingSection>

        {/* ✅ 新增：选择 County 图层（SPEI 来源） */}
        <SettingSection title="County layer for SPEI">
          <SettingRow>
            <div style={{ width: '100%' }}>
              <DataSourceSelector
                types={['WEB_MAP', 'FEATURE_LAYER']}
                useDataSources={this.props.useDataSources}
                onChange={this.onDataSourceChange}
                mustUseDataSource
              />
              <div style={{ marginTop: 6, opacity: 0.7, fontSize: 12 }}>
                Select the county feature layer that contains SPEI_avg_m.
              </div>
            </div>
          </SettingRow>
        </SettingSection>

        {/* 选择 SCTG 类别 */}
        <SettingSection title="Flow Category (SCTG)">
          <SettingRow>
            <Select
              value={category}
              onChange={this.onCategoryChange}
              style={{ width: '100%' }}
            >
              <option value="SCTG01">SCTG01 - Animals &amp; Fish</option>
              <option value="SCTG02">SCTG02 - Cereal Grains</option>
              <option value="SCTG03">
                SCTG03 - Fruits, Vegetables &amp; Ag Products
              </option>
              <option value="SCTG04">
                SCTG04 - Animal Feed, Eggs &amp; Other Animal Products
              </option>
              <option value="SCTG05">
                SCTG05 - Meat, Seafood &amp; Preparations
              </option>
              <option value="SCTG06">
                SCTG06 - Milled Grain Products &amp; Preparations
              </option>
              <option value="SCTG07">
                SCTG07 - Prepared Foods, Fats &amp; Oils
              </option>
              <option value="SCTG08">SCTG08 - Alcoholic Beverages</option>
            </Select>
          </SettingRow>
        </SettingSection>
      </div>
    )
  }
}
